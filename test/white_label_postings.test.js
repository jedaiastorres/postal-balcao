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
for(const webhook of [true,false])test("carteira por CNPJ, isolamento, PIX, duplicidade, recuperação e pausa, webhook="+webhook,async t=>{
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
   }},quote:async input=>{assert.equal(input.declaredValue,80);return changed?[]:[rate];},parseCart:r=>r,readLabel:async url=>url,
   provider:async(url,o)=>{
     if(o.method==="GET"){gets++;return {data:{cartId:1,ready:true,trackingCode:"TRACK",labelA6Url:"https://example.invalid/label",declarationUrl:"https://example.invalid/declaration"}};}
     carts++;
     if(timeout)throw Error();
     const item=JSON.parse(o.body).package[0];
     assert.equal(item.addr_from_cep,args.origin);
     assert.equal(item.extra_declared_value,80);
     assert.deepEqual(item.declaration,first.items);
     return {data:{cartId:carts,ready:false}};
   }});
 await system.rollout();
 const active=async()=>(await pool.query("SELECT * FROM white_label_carriers WHERE posting_pix")).rows;
 assert.deepEqual((await active()).map(c=>c.id),[carrier]);
 const wl={carrier:(await active())[0],account:{role:"WL_OPERATOR",point_id:point,id:id()}};
 const ticket=()=>system.offer(wl,args,{total:100,partnerShare:20,source:"INTEGRATED"},rate,point,null,10);
 const body=()=>({id:ticket().id,total:102,sender:party,recipient:party,description:"livro"});
 const first={...body(),items:[{description:"Livro",quantity:2,value:30},{description:"Estojo",quantity:1,value:20}]};
 await assert.rejects(system.checkout(wl,{...first,items:[]}),/itens/);
 await assert.rejects(system.checkout(wl,{...first,items:first.items.slice(0,1)}),/soma/);
 await assert.rejects(system.checkout({...wl,carrier:{...wl.carrier,id:id()}},first));
 await assert.rejects(system.checkout(wl,{...first,total:101}));
 const responses=await Promise.allSettled([system.checkout(wl,first),system.checkout(wl,first)]);
 assert.equal(responses.filter(r=>r.status==="fulfilled").length,1,JSON.stringify(responses.map(x=>x.reason?.message)));
 assert.equal(charges,1);
 for(const kind of ["receipt","label","declaration"])
   await assert.rejects(system.documentFor(wl,first.id,kind),{status:404});
 assert.equal((await system.list({...wl,account:{...wl.account,point_id:id()}})).length,0);
 assert.equal((await system.list({...wl,carrier:{id:id()}})).length,0);
 const status=async()=> (await system.list(wl))[0].status;
 await system.worker();assert.equal(carts,0);
 await pool.query("UPDATE wl_postings SET updated_at=now()-interval '1 minute'");
 await system.worker();assert.equal(carts,0);assert.equal(await status(),"WAITING");
 if(webhook)await system.event("chk1","CHECKOUT_PAID");
 else await pool.query("UPDATE wl_postings SET updated_at=now()-interval '1 minute'");
 paid=true;
 await system.worker();await system.event("chk1","CHECKOUT_PAID");await system.worker();
 assert.equal(carts,1);assert.equal(await status(),"CART");
 const pdf=await system.documentFor(wl,first.id,"receipt");
 assert.equal(pdf.subarray(0,5).toString(),"%PDF-");
 await assert.rejects(system.documentFor(wl,first.id,"label"),{status:404});
 await pool.query("UPDATE wl_postings SET updated_at=now()-interval '3 minutes'");
 await system.worker();assert.equal(gets,1);assert.equal(await status(),"ISSUED");
 await pool.query("UPDATE wl_postings SET declaration_url=NULL,updated_at=now()-interval '10 minutes' WHERE id=$1",[first.id]);
 await system.worker();
 assert.equal((await system.list(wl,0,"track")).length,1);
 assert.equal((await system.list({...wl,carrier:{id:id()}},0,"TRACK")).length,0);
 const listed=(await system.list(wl))[0];
 for(const kind of ["receipt","label","declaration"]){
   assert.equal(listed[kind],"/api/wl/postings/"+first.id+"/"+kind);
   await assert.rejects(system.documentFor({...wl,carrier:{id:id()}},first.id,kind),{status:404});
   await assert.rejects(system.documentFor({...wl,account:{...wl.account,point_id:id()}},first.id,kind),{status:404});
   if(kind!=="receipt")assert.equal(await system.documentFor(wl,first.id,kind),"https://example.invalid/"+kind);
 }
 assert.equal((await system.list(wl,1)).length,0);
 await pool.query("UPDATE wl_postings SET snapshot=jsonb_set(snapshot,'{invoice}',to_jsonb('NF'::text)) WHERE id=$1",[first.id]);
 await assert.rejects(system.documentFor(wl,first.id,"declaration"),{status:404});
 assert.equal((await system.list(wl))[0].declaration,null);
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
test("retorno do checkout abre o portal correto sem alterar o retorno do Balcão",async()=>{
 const vm=require("node:vm");
 const {readFileSync}=require("node:fs");
 const context={module:{exports:{}},process:{env:{APP_PUBLIC_URL:"https://example.invalid",ASAAS_API_KEY:"mock"}},require,AbortSignal,
   fetch:async(url,opts)=>{
     context.body=JSON.parse(opts.body);
     return {ok:true,headers:{get:()=>"application/json"},json:async()=>({id:"fake"})};
   }};
 vm.runInNewContext(readFileSync(require.resolve("../asaas"),"utf8"),context);
 for(const [code,path] of [["EXPRESS","/wl/EXPRESS"],[undefined,"/"],["//external","/"]]){
   await context.module.exports.createCheckout({orderId:"abc",billingType:"PIX",amount:10,whiteLabelCode:code});
   for(const callback of Object.values(context.body.callback)){
     const u=new URL(callback);
     assert.equal(u.origin,"https://example.invalid");
     assert.equal(u.pathname,path);
     assert.equal(u.searchParams.get("order"),"abc");
   }
 }
});

test("venda direta WL revalida 20% antes e depois do PIX simulado com contrato de ponto a 10%",async t=>{
 const pool=new PGlite();
 t.after(()=>pool.close());
 await pool.exec(`CREATE TABLE white_label_carriers(id UUID PRIMARY KEY,cnpj TEXT,asaas_wallet_id TEXT,integrated_commission_percent numeric,operational_enabled boolean,status text);
 CREATE TABLE wl_points(id uuid,carrier_id uuid,active boolean,unique(carrier_id,id));
 CREATE TABLE wl_clients(id uuid,carrier_id uuid,point_id uuid,active boolean);`);
 await postings.init({query:sql=>pool.exec(sql)});
 const c=(await pool.query("INSERT INTO white_label_carriers(id,cnpj,asaas_wallet_id,integrated_commission_percent,operational_enabled,status,posting_pix) VALUES($1,$2,$3,10,true,'DRAFT',true) RETURNING *",[carrier,cnpj,wallet])).rows[0];
 const wl={carrier:c,account:{id:id(),role:"WL_MASTER"}};
 const checked=[];
 let carts=0;
 const system=postings.create({pool,ready:()=>true,
   quote:async(a,p)=>{checked.push(p);return p===20?[rate]:[];},
   asaas:{grossUp:()=>({grossAmount:102,surcharge:2}),
     createCheckout:async data=>{
       assert.equal(data.partnerWalletId,wallet);
       assert.equal(data.partnerCommission,20);
       return {id:"chk",url:"https://example.invalid",grossAmount:102};
     },asaasFetch:async url=>({data:url.startsWith("/accounts?")?[{walletId:wallet,cpfCnpj:cnpj}]:[payment]})},
   provider:async()=>{carts++;return {data:{cartId:1,ready:false}};},parseCart:r=>r});
 const ticket=system.offer(wl,args,{total:100,partnerShare:20,source:"INTEGRATED"},rate,null,null,0,20);
 await system.checkout(wl,{id:ticket.id,total:102,sender:party,recipient:party,description:"livro"});
 assert.equal(carts,0);
 await system.event("chk","CHECKOUT_PAID");
 await system.worker();
 assert.deepEqual(checked,[20,20]);
 assert.equal(carts,1);
 assert.equal(Number((await system.list(wl))[0].commission),20);
});

test("cartão exige confirmação, valor líquido, carteira e split consistentes",()=>{
 const s={id:"123",method:"CARTAO",wallet,rate,total:105};
 const paid={...payment,billingType:"CREDIT_CARD",value:105,status:"CONFIRMED",
   split:[{...payment.split[0],status:"AWAITING_CREDIT"}]};
 assert.ok(postings.verified(paid,s,"chk"));
 assert.ok(postings.verified({...paid,status:"RECEIVED"},s,"chk"));
 for(const diff of [{billingType:"PIX"},{status:"PENDING"},{status:"AUTHORIZED"},{value:104.99},
    {netValue:99.99},{chargeback:{}},{externalReference:"other"},{deleted:true},{refunds:[{}]},
    {split:[]},{split:[{...paid.split[0],status:"BLOCKED"}]},{split:[{...paid.split[0],walletId:id()}]}])
   assert.equal(postings.verified({...paid,...diff},s,"chk"),false);
});

test("checkout hospedado aceita cartão de crédito à vista com taxa do Balcão",async()=>{
 const context={module:{exports:{}},process:{env:{APP_PUBLIC_URL:"https://example.invalid",ASAAS_API_KEY:"mock"}},require,AbortSignal,
   fetch:async(url,opts)=>{
     context.body=JSON.parse(opts.body);
     return {ok:true,headers:{get:()=>"application/json"},json:async()=>({id:"fake"})};
   }};
 require("node:vm").runInNewContext(require("node:fs").readFileSync(require.resolve("../asaas"),"utf8"),context);
 const gateway=context.module.exports;
 await gateway.createCheckout({orderId:"abc",billingType:"CARTAO",whiteLabelCode:"MFEXPRESS",amount:100,partnerCommission:20,partnerWalletId:wallet});
 assert.deepEqual(context.body.billingTypes,["CREDIT_CARD"]);
 assert.deepEqual(context.body.chargeTypes,["DETACHED"]);
 assert.equal(context.body.items[0].value,gateway.grossUp(100,"CARTAO").grossAmount);
 assert.equal(context.body.splits[0].fixedValue,20);
});

test("cartão e dinheiro em ponto e MASTER só emitem após confirmação válida, uma única vez",async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec(`CREATE TABLE white_label_carriers(id UUID PRIMARY KEY,cnpj TEXT,asaas_wallet_id TEXT,integrated_commission_percent numeric,operational_enabled boolean,status text);
 CREATE TABLE wl_points(id uuid,carrier_id uuid,active boolean,unique(carrier_id,id));
 CREATE TABLE wl_clients(id uuid,carrier_id uuid,point_id uuid,active boolean);`);
 await postings.init({query:sql=>db.exec(sql)});
 await db.query("INSERT INTO wl_points VALUES($1,$2,true)",[point,carrier]);
 const c=(await db.query("INSERT INTO white_label_carriers(id,cnpj,asaas_wallet_id,integrated_commission_percent,operational_enabled,status,posting_pix) VALUES($1,$2,$3,20,true,'DRAFT',true) RETURNING *",[carrier,cnpj,wallet])).rows[0];
 const wl={carrier:c,account:{id:id(),role:"WL_MASTER"}};
 let checkout,paid,cartCount=0;
 const asaas={
   grossUp:(base,m)=>({grossAmount:base+(m==="CARTAO"?5:2)}),
   createCheckout:async data=>{
     const grossAmount=asaas.grossUp(data.amount,data.billingType).grossAmount;
     checkout={...data,id:id(),url:"https://example.invalid",grossAmount};
     return checkout;
   },
   asaasFetch:async url=>url.startsWith("/accounts?")?{data:[{walletId:wallet,cpfCnpj:cnpj}]}:{data:[paid]}
 };
 const system=postings.create({pool:db,ready:()=>true,asaas,quote:async()=>[rate],parseCart:r=>r,
   provider:async()=>({data:{cartId:++cartCount,ready:false}})});
 for(const [method,unit,total,amount,split] of [["CARTAO",point,105,100,20],["DINHEIRO",point,102,90,10],["DINHEIRO",null,102,80,0]]){
   const before=cartCount;
   const offer=system.offer(wl,args,{total:100,partnerShare:20,source:"INTEGRATED"},rate,unit,null,unit?50:0,20);
   const body={id:offer.id,method,total,checkoutTotal:offer.payments[method].checkoutTotal,sender:party,recipient:party,description:"livro"};
   assert.equal(offer.payments[method].total,total);
   await assert.rejects(system.checkout(wl,{...body,method:"BOLETO"}));
   await assert.rejects(system.checkout(wl,{...body,total:total-1}));
   if(method==="DINHEIRO")await assert.rejects(system.checkout(wl,{...body,checkoutTotal:1}));
   await system.checkout(wl,body);
   assert.equal(checkout.amount,amount);
   assert.equal(checkout.partnerCommission,split);
   assert.equal(checkout.billingType,method==="CARTAO"?"CARTAO":"PIX");
   assert.equal(checkout.grossAmount,body.checkoutTotal);
   const row=async()=>(await system.list(wl,0,offer.id))[0];
   assert.equal((await row()).method,method);
   paid={...payment,id:id(),externalReference:offer.id,checkoutSession:checkout.id,status:"PENDING",
     billingType:method==="CARTAO"?"CREDIT_CARD":"PIX",value:checkout.grossAmount,netValue:amount,
     split:split?[{walletId:wallet,status:"DONE",fixedValue:split}]:[]};
   await system.event(checkout.id,"CHECKOUT_PAID");await system.worker();
   assert.equal(cartCount,before);
   assert.equal((await row()).receipt,null);
   paid.status=method==="CARTAO"?"CONFIRMED":"RECEIVED";
   await system.worker();await system.event(checkout.id,"CHECKOUT_PAID");await system.worker();
   assert.equal(cartCount,before+1);
   assert.ok((await row()).receipt);
   assert.equal(Number((await row()).total),total);
 }
});

test("sem financeiro há apenas prévias sem autorização de cobrança",async()=>{
 const system=postings.create({asaas:require("../asaas"),ready:()=>true});
 const wl={carrier:{id:carrier,operational_enabled:true,asaas_wallet_id:wallet,posting_pix:false},account:{id:id(),role:"WL_MASTER"}};
 const offer=system.offer(wl,args,{total:100,partnerShare:20,source:"INTEGRATED"},rate,null,null,0,20);
 assert.equal(offer.id,undefined);
 assert.deepEqual(Object.keys(offer.payments),["PIX","CARTAO","DINHEIRO"]);
 await assert.rejects(system.checkout(wl,{method:"CARTAO",id:id()}),/Cotação expirada/);
});
