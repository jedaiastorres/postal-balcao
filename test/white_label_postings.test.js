"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {PGlite}=require("@electric-sql/pglite");
const {randomUUID:id}=require("node:crypto");
const postings=require("../white_label_postings");
const wallet=id(),cnpj="12345678000190",carrier=id(),point=id();
const rate={providerServiceName:"Pac",postalCompanyId:8,precoVenda:100,providerCost:70,comissaoParceiro:20};
const args={origin:"68515000",destination:"66000000",weight:500,length:20,width:20,height:10,declaredValue:80};
const party={name:"Teste",phone:"91912345678",document:"52998224725",city:"Cidade",address:"Rua",number:"1",neighborhood:"Centro",cep:"99999999"};
const payment={status:"RECEIVED",value:102,netValue:100,billingType:"PIX",id:"pay",checkoutSession:"chk",
 split:[{walletId:wallet,fixedValue:20,status:"DONE"}]};
test("rejeita divergência de checkout, valor, método, líquido, estorno e beneficiário",()=>{
 const s={total:102,wallet,rate};
 assert.ok(postings.verified(payment,s,"chk"));
 for(const diff of [{status:"CONFIRMED"},{checkoutSession:"x"},{value:100},{netValue:99},{deleted:true},
   {billingType:"CREDIT_CARD"},{refunds:[{}]},{split:[]},{split:[{walletId:id(),fixedValue:20}]}])
   assert.equal(postings.verified({...payment,...diff},s,"chk"),false);
});
test("carteira por CNPJ, isolamento, PIX, duplicidade, recuperação e pausa",async t=>{
 const pool=new PGlite();
 t.after(()=>pool.close());
 await pool.exec(`CREATE TABLE white_label_carriers(id UUID PRIMARY KEY,cnpj TEXT,asaas_wallet_id TEXT,integrated_commission_percent numeric,operational_enabled boolean,status text);
 CREATE TABLE wl_points(id uuid,carrier_id uuid,active boolean,unique(carrier_id,id));
 CREATE TABLE wl_clients(id uuid,carrier_id uuid,point_id uuid,active boolean);`);
 await postings.init({query:sql=>pool.exec(sql)});
 await postings.init({query:sql=>pool.exec(sql)});
 await pool.query("INSERT INTO wl_points VALUES($1,$2,true)",[point,carrier]);
 await pool.query("INSERT INTO white_label_carriers VALUES($1,$2,$3,20,true,'DRAFT'),($4,'11111111111111',$5,20,true,'DRAFT'),($6,$2,$7,20,false,'DRAFT')",[carrier,cnpj,wallet,id(),id(),id(),id()]);
 let charges=0,carts=0,gets=0,timeout=false,paid=false,changed=false;
 const system=postings.create({pool,ready:()=>true,asaas:{
   grossUp:()=>({grossAmount:102,surcharge:2}),
   createCheckout:async data=>{
     assert.equal(data.amount,100);assert.equal(data.partnerWalletId,wallet);
     return {id:"chk"+(++charges),url:"https://example.invalid",grossAmount:102};
   },
   asaasFetch:async url=>{
     if(url.startsWith("/accounts?"))return {data:[{walletId:wallet,cpfCnpj:cnpj}]};
     const checkoutSession=url.split("=")[1];
     return {data:[{...payment,checkoutSession,id:"pay"+checkoutSession,status:paid?"RECEIVED":"PENDING"}]};
   }},quote:async()=>changed?[]:[rate],parseCart:r=>r,
   provider:async(url,o)=>{
     if(o.method==="GET"){gets++;return {data:{cartId:1,ready:true,trackingCode:"TRACK",labelA6Url:"https://example.invalid/label"}};}
     carts++;
     if(timeout)throw Error();
     const item=JSON.parse(o.body).package[0];
     assert.equal(item.addr_from_cep,args.origin);
     assert.equal(item.declaration[0].value,80);
     return {data:{cartId:carts,ready:false}};
   }});
 await system.rollout();
 const active=async()=>(await pool.query("SELECT * FROM white_label_carriers WHERE posting_pix")).rows;
 assert.deepEqual((await active()).map(c=>c.id),[carrier]);
 const wl={carrier:(await active())[0],account:{role:"WL_OPERATOR",point_id:point,id:id()}};
 const ticket=()=>system.offer(wl,args,{total:100,partnerShare:20,source:"INTEGRATED"},rate,point,null,10);
 const body=()=>({id:ticket().id,total:102,sender:party,recipient:party,description:"livro"});
 const first=body();
 await assert.rejects(system.checkout({...wl,carrier:{...wl.carrier,id:id()}},first));
 await assert.rejects(system.checkout(wl,{...first,total:101}));
 const responses=await Promise.allSettled([system.checkout(wl,first),system.checkout(wl,first)]);
 assert.equal(responses.filter(r=>r.status==="fulfilled").length,1,JSON.stringify(responses.map(x=>x.reason?.message)));
 assert.equal(charges,1);
 assert.equal((await system.list({...wl,account:{...wl.account,point_id:id()}})).length,0);
 assert.equal((await system.list({...wl,carrier:{id:id()}})).length,0);
 const status=async()=> (await system.list(wl))[0].status;
 await system.worker();assert.equal(carts,0);
 await system.event("chk1","CHECKOUT_PAID");await system.worker();assert.equal(carts,0);
 paid=true;
 await system.worker();await system.event("chk1","CHECKOUT_PAID");await system.worker();
 assert.equal(carts,1);assert.equal(await status(),"CART");
 await pool.query("UPDATE wl_postings SET updated_at=now()-interval '3 minutes'");
 await system.worker();assert.equal(gets,1);assert.equal(await status(),"ISSUED");
 timeout=true;
 await system.checkout(wl,body());await system.event("chk2","CHECKOUT_PAID");await system.worker();await system.worker();
 assert.equal(await status(),"REVIEW");assert.equal(carts,2);
 await system.checkout(wl,body());changed=true;
 await system.event("chk3","CHECKOUT_PAID");await system.worker();assert.equal(await status(),"REVIEW");assert.equal(carts,2);
 changed=false;
 await system.checkout(wl,body());await pool.query("UPDATE white_label_carriers SET posting_pix=false");
 await system.rollout();assert.equal((await active()).length,0);
 await system.event("chk4","CHECKOUT_PAID");await system.worker();assert.equal(carts,2);assert.equal(await status(),"REVIEW");
});
test("diagnóstico de carteira distingue falta de vínculo, divergência e acesso negado sem ativar",async()=>{
 const pool={query:async sql=>{assert.match(sql,/^SELECT/);return {rows:[]};}};
 const c={id:carrier,asaas_wallet_id:wallet,cnpj};
 for(const [data,expected] of [[[],"UNLINKED"],[[{walletId:wallet,cpfCnpj:"11111111111111"}],"MISMATCH"],[null,"ACCESS"]]){
   const asaas={asaasFetch:async(path,options)=>{
     assert.equal(options.method,"GET");
     if(!data)throw Object.assign(Error(),{status:403});
     return {data};
   }};
   assert.equal(await postings.create({pool,asaas}).walletStatus(c),expected);
 }
});
