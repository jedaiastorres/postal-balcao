const test=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {confirmedCheckout,cartPayment,enrichCart,declarationUrls}=require('../shipment_sync');
test("confirma somente cobrança única do checkout correspondente, método e valor exatos",()=>{
 const order={id:"a",payment_checkout_id:"chk",payment_method:"PIX",payment_amount:"12.50"};
 const pay={id:"p",billingType:"PIX",checkoutSession:"chk",status:"RECEIVED",value:12.50};
 assert.ok(confirmedCheckout(order,{data:[pay]}));
 for(const change of [{value:11},{deleted:true},{refunds:[1]},{checkoutSession:"c"},{externalReference:"other"},{billingType:"CREDIT_CARD"},{status:"CONFIRMED"}])
   assert.equal(confirmedCheckout(order,{data:[{...pay,...change}]}),false);
 assert.equal(confirmedCheckout(order,{data:[pay,pay]}),false);
 assert.ok(confirmedCheckout({...order,payment_method:"CARTAO"},{data:[{...pay,billingType:"CREDIT_CARD",status:"CONFIRMED"}]}));
});
test("ausência de confirmação não equivale a pagamento ou dívida",async()=>{
 const cart={id:42,packages:[{id:2,postal_status:'awaiting'}]};
 assert.equal(cartPayment(cart,cart.packages),null);
 await assert.rejects(enrichCart(cart,43,()=>assert.fail()));
 await enrichCart(cart,42,async(path,opt)=>{assert.equal(opt.method,"GET");assert.equal(path,"/package/2");return {data:{data:{id:2,paid:true}}};});
 assert.equal(cartPayment(cart,cart.packages),true);
 assert.equal(cartPayment(cart,[...cart.packages,{paid:false}]),false);
});
test("declaração só com PDFs de todos os volumes e sem nota",()=>{
 const order={status:"LABEL_AVAILABLE",payment_status:"PAID",package_count:2,shipment_volumes:[{declarationUrl:"a"},{declarationUrl:"b"}]};
 assert.deepEqual(declarationUrls(order),["a","b"]);
 for(const changes of [{payment_status:"PENDING"},{invoice_number:"NF"},{is_simulation:true},{package_count:3},{status:"SHIPMENT_ERROR"}])
   assert.deepEqual(declarationUrls({...order,...changes}),[]);
});
test("confirmação concorrente não repete a baixa nem permite expiração tardia",async t=>{
 const pg=new PGlite();t.after(()=>pg.close());
 const dbText=require('node:fs').readFileSync(require.resolve('../db'),'utf8');
 const pool={connect:async()=>({query:(...args)=>pg.query(...args),release(){}})};
 const claim=new Function('requireDb',dbText.slice(dbText.indexOf("async function claimCheckout"),dbText.indexOf("async function findUserByEmail"))+";return claimCheckout")(()=>pool);
 await pg.exec(`CREATE TABLE freight_orders(id text,payment_checkout_id text,payment_status text,status text,payment_method text,paid_at timestamp,updated_at timestamp,is_simulation boolean default false,conect_cart_id text,conect_package_id text);
 INSERT INTO freight_orders(id,payment_checkout_id,payment_status,status,payment_method) VALUES ('a','chk','PENDING','PAYMENT_PENDING','PIX'),('b','ch2','PENDING','PAYMENT_PENDING','PIX');
 CREATE TABLE order_addons(order_id text,item_id text);`);
 const order={id:'a',payment_checkout_id:'chk'};
 assert.equal((await claim(order,"PAYMENT_CONFIRMED")).payment_status,"PAID");
 assert.equal(await claim(order,"PAYMENT_CONFIRMED"),undefined);
 assert.equal(await claim(order,"PAYMENT_EXPIRED"),undefined);
 assert.equal((await claim({id:"b",payment_checkout_id:"ch2"},"PAYMENT_CANCELED")).payment_status,"CANCELED");
});
test("conciliação da compra já paga é única e não libera etiqueta sem emissão",async t=>{
 const pg=new PGlite();t.after(()=>pg.close());
 const sql=require('node:fs').readFileSync(require.resolve('../db'),'utf8').match(/WITH receipt AS \([\s\S]*?AWAITING_PROVIDER_CONFIRMATION'`/)[0].slice(0,-1);
 await pg.exec(`CREATE TABLE freight_orders(id uuid PRIMARY KEY,conect_cart_id text,conect_package_id text,payment_status text,is_simulation boolean,status text,provider_payment_status text,provider_payment_last_error text);
 CREATE TABLE order_events(id uuid PRIMARY KEY,order_id uuid,event_type text,title text,detail text);
 INSERT INTO freight_orders VALUES('99beaaaf-f4de-4226-9668-0988d6dcf14a','197160','278558','PAID',false,'PROVIDER_PAYMENT_PENDING','AWAITING_PROVIDER_CONFIRMATION',null);`);
 await pg.query(sql);await pg.query(sql);
 assert.equal((await pg.query('SELECT * FROM order_events')).rows.length,1);
 assert.deepEqual((await pg.query('SELECT status,provider_payment_status FROM freight_orders')).rows[0],{status:'PROVIDER_PAYMENT_PENDING',provider_payment_status:'PAID_AWAITING_LABEL'});
});
