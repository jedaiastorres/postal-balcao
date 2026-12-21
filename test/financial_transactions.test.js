const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');const{createRequire}=require('node:module');const{randomUUID}=require('node:crypto');const{PGlite}=require('@electric-sql/pglite');const{withTransaction}=require('../database_transaction');
function load(file,overrides){const filename=path.resolve(__dirname,'..',file),module={exports:{}};const local=createRequire(filename);vm.runInNewContext(fs.readFileSync(filename,'utf8'),{module,exports:module.exports,require:name=>overrides[name]||local(name),process:{env:{DATABASE_URL:'postgresql://test-only'}},console,Buffer},{filename});return module.exports;}
test('wallet, top-up, inventory and user operations preserve database invariants',async t=>{
 const pg=new PGlite();await pg.waitReady;let leased=false,tail=Promise.resolve(),connections=0,releases=0;
 const query=async(sql,args)=>{const r=args?.length?await pg.query(sql,args):(await pg.exec(sql)).at(-1);return{...r,rowCount:r.affectedRows??r.rows?.length??0};};
 const pool={query:async(...args)=>{assert.equal(leased,false,'transaction escaped to the pool');return query(...args);},connect:async()=>{
   const prior=tail;let done;tail=new Promise(resolve=>{done=resolve;});await prior;leased=true;connections++;
   return{query,release(){assert.equal(leased,true);leased=false;releases++;done();}};
 }};
 const core=load('db.js',{pg:{Pool:function(){return pool;}}}),client=load('client_db.js',{'./db':core});
 try{
  await core.initDb();await client.initClientDb();
  const user=randomUUID(),other=randomUUID();
  await query("INSERT INTO app_users(id,email,name,password_hash,role) VALUES($1,'one@test.local','One','first','CLIENT'),($2,'two@test.local','Two','second','CLIENT')",[user,other]);
  await query('INSERT INTO customer_accounts(user_id,wallet_balance) VALUES($1,100),($2,50)',[user,other]);
  const balance=async()=>Number((await client.getWallet(user)).balance);
  await t.test('credits and debits repeat safely and bind idempotency keys to their owner and amount',async()=>{
   await client.creditWallet(user,25,{idempotencyKey:'credit-test'});await client.debitWallet(user,10,{idempotencyKey:'debit-test'});
   assert.equal(await balance(),115);
   assert.equal((await client.creditWallet(user,25,{idempotencyKey:'credit-test'})).duplicate,true);
   assert.equal((await client.debitWallet(user,10,{idempotencyKey:'debit-test'})).duplicate,true);
   await assert.rejects(client.creditWallet(user,99,{idempotencyKey:'credit-test'}),e=>e.status===409);
   await assert.rejects(client.creditWallet(other,25,{idempotencyKey:'credit-test'}),e=>e.status===409);
   assert.equal(await balance(),115);assert.equal(Number((await client.getWallet(other)).balance),50);
   assert.equal((await query('SELECT * FROM wallet_transactions')).rows.length,2);
  });
  await t.test('failed ledger inserts roll back the wallet change',async()=>{
   await query(`CREATE FUNCTION reject_ledger_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.description='force-failure' THEN RAISE EXCEPTION 'forced ledger failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_ledger_test BEFORE INSERT ON wallet_transactions FOR EACH ROW EXECUTE FUNCTION reject_ledger_test()`);
   await assert.rejects(client.creditWallet(user,5,{description:'force-failure'}),/forced ledger failure/);
   await assert.rejects(client.debitWallet(user,5,{description:'force-failure'}),/forced ledger failure/);
   assert.equal(await balance(),115);assert.equal((await query('SELECT * FROM wallet_transactions')).rows.length,2);
  });
  await t.test('parallel repeats credit once and insufficient debits never overdraw',async()=>{
   const result=await Promise.all([client.creditWallet(user,5,{idempotencyKey:'parallel'}),client.creditWallet(user,5,{idempotencyKey:'parallel'})]);
   assert.equal(result.filter(r=>r.duplicate).length,1);assert.equal(await balance(),120);
   await assert.rejects(client.debitWallet(user,121),/Saldo insuficiente/);assert.equal(await balance(),120);
   for(const amount of [0,-1,NaN,Infinity])await assert.rejects(client.creditWallet(user,amount));
   await assert.rejects(client.createClientOrderAndDebit({totalAmount:-5}));
  });
  await t.test('a paid top-up cannot credit twice and orphaned ledger conflicts fail closed',async()=>{
   const topup=await client.createTopup({userId:user,amount:20,fee:2,totalAmount:22,paymentMethod:'PIX',isSimulation:true});
   await client.markTopupPaid(topup.id);await client.markTopupPaid(topup.id);assert.equal(await balance(),140);
   const pending=await client.createTopup({userId:user,amount:15,fee:1,totalAmount:16,paymentMethod:'PIX'});
   await query("INSERT INTO wallet_transactions(id,user_id,transaction_type,amount,idempotency_key) VALUES($1,$2,'TOPUP',15,$3)",[randomUUID(),user,'topup:'+pending.id]);
   await assert.rejects(client.markTopupPaid(pending.id),/conciliação/);assert.equal(await balance(),140);
   assert.equal((await client.getTopup(pending.id)).status,'PENDING');
  });
  const item=randomUUID(),order=randomUUID(),owner='point@test.local';
  await query("INSERT INTO catalog_items(id,code,item_type,name,track_stock) VALUES($1,'TEST','PRODUCT','Caixa',TRUE)",[item]);
  await query("INSERT INTO freight_orders(id,partner_email,status,payment_method,payment_status,sale_price,partner_commission,postal_margin,provider_cost,sender,recipient,items,package_data) VALUES($1,$2,'PAYMENT_PENDING','PIX','PENDING',20,2,3,15,'{}','{}','[]','{}')",[order,owner]);
  await t.test('inventory receipts and reservations roll back completely on failure',async()=>{
   await core.receiveInventory(owner,item,8,'initial');
   await query(`CREATE FUNCTION reject_inventory_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.note='force-failure' THEN RAISE EXCEPTION 'forced inventory failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_inventory_test BEFORE INSERT ON inventory_movements FOR EACH ROW EXECUTE FUNCTION reject_inventory_test()`);
   await assert.rejects(core.receiveInventory(owner,item,2,'force-failure'),/forced inventory failure/);
   const addon={itemId:item,itemCode:'TEST',itemType:'PRODUCT',itemName:'Caixa',quantity:2,unitPrice:1,totalPrice:2,pointRevenue:2,postalRevenue:0,providerRevenue:0,trackStock:true};
   await assert.rejects(core.insertOrderAddons(order,owner,[addon,{...addon,quantity:100}]),/Estoque insuficiente/);
   const stock=(await query('SELECT * FROM partner_inventory WHERE item_id=$1',[item])).rows[0];assert.equal(Number(stock.quantity),8);assert.equal(Number(stock.reserved_quantity),0);
   assert.equal((await core.getOrderAddons(order)).length,0);
   await core.insertOrderAddons(order,owner,[addon]);
   await assert.rejects(withTransaction(pool,async connection=>{await core.consumeOrderInventory(order,owner,connection);throw Error('later failure');}),/later failure/);
   const rolledBack=(await query('SELECT * FROM partner_inventory WHERE item_id=$1',[item])).rows[0];assert.equal(Number(rolledBack.quantity),8);assert.equal(Number(rolledBack.reserved_quantity),2);
  });
  await t.test('duplicate user creation preserves credentials and security changes invalidate sessions',async()=>{
   await assert.rejects(core.createUser({email:'one@test.local',name:'Overwrite',passwordHash:'bad',role:'ADMIN'}),e=>e.code==='23505');
   assert.equal((await core.getUserById(user)).password_hash,'first');
   await core.updateUser(user,{name:'Renamed'});assert.equal((await core.getUserById(user)).session_version,0);
   await core.updateUser(user,{passwordHash:'new-password-hash'});assert.equal((await core.getUserById(user)).session_version,1);
   await core.updateUser(user,{active:false});await core.updateUser(user,{active:true});assert.equal((await core.getUserById(user)).session_version,3);
  });
  assert.equal(connections,releases);assert.equal(leased,false);
 }finally{await pg.close();}
});
