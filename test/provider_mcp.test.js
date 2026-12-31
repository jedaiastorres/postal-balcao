"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createMcpReconciler,readRemoteShipment}=require("../provider_mcp");
const {enrichCart,cartPayment}=require("../shipment_sync");
const env={CONECTENVIOS_MCP_MODE:"READ_ONLY",CONECTENVIOS_MCP_ACCOUNT_ACK:"VERIFIED_SAME_ACCOUNT",CONECTENVIOS_MCP_TOKEN:"fake-test-only",CONECTENVIOS_TOKEN:"fake-other"};
const pkg={id:270817,cart_id:190311,postal_service_price:"200.60"};
const result=(over={})=>({structuredContent:{shipment:{package_id:270817,price_cents:20060,paid:false,status:"awaiting",...over}}});
test("read-only mode requires separate verified account token",async()=>{
 for(const e of [{},{...env,CONECTENVIOS_MCP_MODE:"OFF"},{...env,CONECTENVIOS_MCP_ACCOUNT_ACK:""},{...env,CONECTENVIOS_TOKEN:"fake-test-only"}]){
  const read=createMcpReconciler({env:e,read:()=>{throw Error("unexpected call");}});
  assert.equal(await read(pkg),null);
 }
});
test("real-shaped result, false and true, strips all third-party data",async()=>{
 for(const paid of [false,true]){
  const read=createMcpReconciler({env,read:async(id,token)=>{assert.equal(id,270817);assert.equal(token,"fake-test-only");return result({paid,recipient:{document:"not retained"}});}});
  assert.deepEqual(await read(pkg),{paid});
 }
});
test("rejects mismatching id, price, cancellation, ambiguous or error responses",async()=>{
 for(const r of [result({package_id:279544}),result({price_cents:20061}),result({status:"cancelled"}),result({paid:"true"}),{isError:true},{}]){
  const read=createMcpReconciler({env,read:async()=>r});
  assert.equal(await read(pkg),null);
 }
});
test("bounded concurrency and cooldown on failure; no repeated requests",async()=>{
 let now=0,n=0,release;
 const read=createMcpReconciler({env,now:()=>now,read:()=>{n++;return new Promise(r=>release=r);}});
 const pending=read(pkg);assert.equal(await read(pkg),null);
 release({isError:true});assert.equal(await pending,null);
 assert.equal(await read(pkg),null);assert.equal(n,1);
 now=60000;const again=read(pkg);release(result());assert.deepEqual(await again,{paid:false});assert.equal(n,2);
});
test("shared cart enrichment fallback only when API state is unknown; no POST",async()=>{
 const provider=async(path,o)=>{assert.equal(path,"/package/270817");assert.equal(o.method,"GET");return {data:{id:270817,cart_id:190311}};};
 const cart={id:190311,packages:[{...pkg}]};
 await enrichCart(cart,190311,provider,async p=>{assert.equal(p.id,270817);return {paid:false};});
 assert.equal(cartPayment(cart,cart.packages),false);
 await enrichCart(cart,190311,provider,()=>{throw Error("must not read");});
 assert.equal(cartPayment(cart,cart.packages),false);
 const fresh={id:190311,packages:[{...pkg}]};
 await enrichCart(fresh,190311,provider,async()=>({paid:true}));
 assert.equal(cartPayment(fresh,fresh.packages),true);
});
test("API explicit paid state, wrong cart and cross-cart package cannot query MCP",async()=>{
 let calls=0;
 const mcp=async()=>{calls++;return {paid:true};};
 const cart={id:190311,packages:[{...pkg}]};
 await enrichCart(cart,190311,async()=>({data:{id:270817,cart_id:190311,paid:false}}),mcp);
 assert.equal(calls,0);assert.equal(cartPayment(cart,cart.packages),false);
 await assert.rejects(enrichCart(cart,123,async()=>{},mcp),/Carrinho/);
 await assert.rejects(enrichCart({id:190311,packages:[{...pkg,cart_id:123}]},190311,async()=>{},mcp),/Pacote/);
 const other={id:190311,packages:[{...pkg}]};
 await enrichCart(other,190311,async()=>({data:{id:270818,cart_id:190311}}),mcp);
 assert.equal(calls,0);
});
test("official SDK runs actual HTTP protocol against intercepted responses without network",async()=>{
 const calls=[];
 const fetchImpl=async(url,o)=>{
  assert.equal(String(url),"https://app.conectenvios.com.br/mcp");
  assert.equal(new Headers(o.headers).get("authorization"),"Bearer test-only");
  assert.equal(o.redirect,"error");
  if(o.method==="GET")return new Response(null,{status:405});
  assert.equal(o.method,"POST");
  const b=JSON.parse(o.body);calls.push(b.method);
  if(b.method==="notifications/initialized")return new Response(null,{status:202});
  let value;
  if(b.method==="initialize")value={protocolVersion:b.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"test",version:"1"}};
  else{assert.equal(b.method,"tools/call");assert.deepEqual(b.params,{name:"get_shipment",arguments:{package_id:270817}});value={content:[{type:"text",text:JSON.stringify(result().structuredContent)}]};}
  return Response.json({jsonrpc:"2.0",id:b.id,result:value});
 };
 const r=await readRemoteShipment(270817,"test-only",{fetchImpl});
 assert.deepEqual(JSON.parse(r.content[0].text),result().structuredContent);
 assert.deepEqual(calls,["initialize","notifications/initialized","tools/call"]);
});
