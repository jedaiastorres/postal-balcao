"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const express=require("express"),{PGlite}=require("@electric-sql/pglite");
const {randomUUID}=require("node:crypto");
const checkout=require("../checkout_rates");
const fs=require("node:fs"),vm=require("node:vm");

test("checkout keys isolate shops, revoke access and never authorize financial operations",async t=>{
  const pg=new PGlite();await pg.waitReady;
  const pool={query:async(sql,args)=>args?pg.query(sql,args):(await pg.exec(sql)).at(-1)};
  await pg.exec(`CREATE TABLE app_users(id UUID PRIMARY KEY,active BOOLEAN,role TEXT);
    CREATE TABLE customer_accounts(user_id UUID PRIMARY KEY,default_sender JSONB);
    CREATE TABLE ecommerce_connections(id UUID PRIMARY KEY,user_id UUID,platform TEXT,status TEXT);`);
  await checkout.init(pool);await checkout.init(pool);
  const owner=randomUUID(),other=randomUUID(),connectionId=randomUUID();
  await pool.query("INSERT INTO app_users VALUES($1,TRUE,'CLIENT'),($2,TRUE,'CLIENT')",[owner,other]);
  await pool.query(`INSERT INTO customer_accounts VALUES($1,'{"cep":"68515000"}')`,[owner]);
  await pool.query("INSERT INTO ecommerce_connections VALUES($1,$2,'WOOCOMMERCE','CONNECTED')",[connectionId,owner]);
  const app=express();app.use(express.json());
  const audits=[],quotes=[];
  const auth=(req,res,next)=>{req.user={userId:req.get("x-user")};if(!req.user.userId)return res.sendStatus(401);next();};
  const roles=()=>((_req,_res,next)=>next());
  checkout.register(app,{pool:()=>pool,requireAuth:auth,requireRole:roles,
    publicUrl:()=>"https://postal.example.test",audit:async(...args)=>audits.push(args.slice(1)),
    clientDb:{getConnectionById:async id=>(await pool.query("SELECT * FROM ecommerce_connections WHERE id=$1",[id])).rows[0],
      getCustomerAccount:async userId=>(await pool.query("SELECT * FROM customer_accounts WHERE user_id=$1",[userId])).rows[0]},
    quote:async(user,body)=>{quotes.push({user,body});return [{postalCompanyId:1,transportadora:"Correios",produto:"PAC",prazoEntrega:5,precoVenda:39.9,providerCost:12,postalMargin:7,selectionToken:"NEVER_EXPOSE"}];}
  });
  const server=app.listen(0,"127.0.0.1");await new Promise(resolve=>server.once("listening",resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await pg.close();});
  const base=`http://127.0.0.1:${server.address().port}`;
  const config=`/api/client/connections/${connectionId}/checkout`,rates=`/api/integrations/v1/checkout/${connectionId}/rates`;
  const send=async(path,{user,key,body,method="POST"}={})=>{
    const response=await fetch(base+path,{method,headers:{"content-type":"application/json",...(user?{"x-user":user}:{}),...(key?{authorization:"Bearer "+key}:{})},...(method==="GET"?{}:{body:JSON.stringify(body||{})})});
    return{status:response.status,body:response.headers.get("content-type")?.includes("json")?await response.json():null,cache:response.headers.get("cache-control")};
  };
  assert.equal((await send(config,{user:other})).status,404);
  assert.equal((await send(config,{})).status,401);
  const created=await send(config,{user:owner});assert.equal(created.status,200);
  const key=created.body.key;assert.match(key,/^[a-f0-9]{64}$/);
  assert.notEqual((await pool.query("SELECT secret_hash FROM ecommerce_checkout_keys")).rows[0].secret_hash,key);
  assert.equal((await send(config,{user:owner,method:"GET"})).body.key,undefined);
  assert.equal((await send(rates,{key:"a".repeat(64)})).status,401);
  assert.equal((await send(rates,{key,body:{country:"US",currency:"BRL"}})).status,422);
  const quote=await send(rates,{key,body:{country:"BR",currency:"BRL",cepOrigem:"99999999",cepDestino:"01001000"}});
  assert.equal(quote.status,200);assert.equal(quote.cache,"no-store");
  assert.equal(quote.body.rates[0].amount,3990);assert.match(quote.body.rates[0].name,/^Postal Serviços/);
  assert.equal(quotes[0].body.cepOrigem,"68515000");assert.equal(quotes[0].user.userId,owner);
  assert.doesNotMatch(JSON.stringify(quote.body),/providerCost|postalMargin|selectionToken|NEVER_EXPOSE/);
  await pool.query("UPDATE ecommerce_connections SET status='SYNCING' WHERE id=$1",[connectionId]);
  assert.equal((await send(rates,{key,body:{country:"BR",currency:"BRL"}})).status,200);
  await pool.query("UPDATE ecommerce_connections SET status='CONNECTED' WHERE id=$1",[connectionId]);
  const rotated=await send(config,{user:owner});assert.notEqual(rotated.body.key,key);
  assert.equal((await send(rates,{key})).status,401);
  const second=rotated.body.key;
  await pool.query("UPDATE app_users SET active=FALSE WHERE id=$1",[owner]);
  assert.equal((await send(rates,{key:second})).status,401);
  await pool.query("UPDATE app_users SET active=TRUE WHERE id=$1",[owner]);
  await pool.query("UPDATE ecommerce_connections SET status='DISCONNECTED' WHERE id=$1",[connectionId]);
  assert.equal((await send(rates,{key:second})).status,401);
  assert.equal((await send(config,{user:owner})).status,409);
  await pool.query("UPDATE ecommerce_connections SET status='CONNECTED' WHERE id=$1",[connectionId]);
  await send(config,{user:owner,body:{enabled:false}});
  assert.equal((await send(rates,{key:second})).status,401);
  assert.doesNotMatch(JSON.stringify(audits),new RegExp(key+"|"+second));
  assert.equal((await send("/api/integrations/v1/checkout/not-a-uuid/rates",{key})).status,401);
});

test("checkout omits unusable prices and deadlines instead of promising free freight or zero days",()=>{
  const valid={precoVenda:12.34,prazoEntrega:3,produto:"Expresso",transportadora:"Operadora",postalCompanyId:2};
  const out=checkout.ratesResponse([valid,{...valid,precoVenda:NaN},{...valid,precoVenda:0},{...valid,prazoEntrega:0},{...valid,prazoEntrega:1.5}]);
  assert.equal(out.rates.length,1);assert.equal(out.rates[0].amount,1234);
});

test("imported WooCommerce orders retain the checkout charge for reconciliation only",()=>{
  const ecommerce=require("../ecommerce_connectors");
  const order=ecommerce.normalizeWooOrder({id:123,currency:"BRL",shipping_lines:[{method_id:"postal_servicos",method_title:"Postal Serviços — PAC",total:"23.99",total_tax:"0",meta_data:[{key:"_postal_rate_id",value:"b".repeat(24)}]}]});
  assert.equal(order.source.postalCheckout[0].chargedAmount,23.99);
  assert.equal(order.source.postalCheckout[0].rateId,"b".repeat(24));
  assert.equal(order.selectionToken,undefined);
});

test("checkout reuses point pricing and adds hub transfer once, never twice to Postal own rates",async()=>{
  let registered;const calls=[];
  const source=fs.readFileSync(require.resolve("../server"),"utf8");
  const start=source.indexOf("checkoutRates.register(app,{");
  const block=source.slice(start,source.indexOf('app.get("/api/client/connections"',start));
  const pricing=require("../quote_pricing");
  const context=vm.createContext({app:{},checkoutRates:{register(_app,config){registered=config;}},db:{pool:{}},clientDb:{},requireAuth(){},requireRole(){},audit(){},process:{env:{}},TOKEN:"configured",publicQuote:{validatePublicQuote:()=>({cepFrom:"68515000",cepTo:"01001000",volumes:[{weightGrams:1000}]})},parseQuoteVolumes(){},
    resolveOperationalQuoteOrigin:async()=>({providerCepFrom:"68515999",store:{commission_percent:20},overridden:true}),
    quotePricing:pricing,PARTNER_COMMISSION:0.2,HUB_TRANSFER_FEE_PER_PACKAGE:5,CONECTENVIO_QUOTE_CONCURRENCY:3,
    mapWithConcurrency:async(values,_limit,fn)=>Promise.all(values.map(fn)),
    fetchProviderQuoteCached:async(cep)=>{calls.push(cep);return{data:{cost:40}};},
    normalizeQuote:(data,rate)=>[{precoVenda:pricing.sellPriceFromCost(data.cost,rate,0.1).salePrice}],
    aggregateVolumeQuoteSets:sets=>sets.flat(),
    offerPostalRegional:async()=>({carrierMode:"POSTAL_OWN",precoVenda:75}),
    round2:n=>Math.round((n+Number.EPSILON)*100)/100});
  vm.runInContext(block,context);
  const result=await registered.quote({role:"CLIENT",userId:"owner"},{});
  assert.equal(result[0].precoVenda,75);
  assert.equal(result[1].precoVenda,62.14);
  assert.deepEqual(calls,["68515999"]);
});
