"use strict";

// Official MCP endpoint. Separate read:account token, no browser, no LLM and
// no mutation tools exposed to a webhook or worker. Tool response data is untrusted.
const ENDPOINT="https://app.conectenvios.com.br/mcp";
const TIMEOUT_MS=10000;
const COOLDOWN_MS=60000;
const cents=v=>{
 const s=String(v??"");
 if(!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(s))return null;
 const [a,b=""]=s.split(".");
 const n=Number(a)*100+Number(b.padEnd(2,"0"));
 return Number.isSafeInteger(n)&&n>0?n:null;
};
function numericId(v){
 const s=String(v??"");
 return /^[1-9]\d*$/.test(s)&&Number.isSafeInteger(Number(s))?Number(s):null;
}
function parseShipment(result,id,expectedCents){
 if(result?.isError)return null;
 let data=result?.structuredContent;
 if(data==null){
  const content=result?.content;
  if(!Array.isArray(content)||content.length!==1||content[0]?.type!=="text"||typeof content[0].text!=="string")return null;
  try{data=JSON.parse(content[0].text);}catch{return null;}
 }
 const s=data?.shipment;
 // Require identity and monetary agreement; never copy recipient, address,
 // sender, label links or arbitrary fields out of this response.
 if(!s||s.package_id!==id||s.price_cents!==expectedCents||typeof s.paid!=="boolean"||
    s.status==="cancelled")return null;
 return {paid:s.paid};
}
async function readRemoteShipment(id,token,{fetchImpl=globalThis.fetch}={}){
 const {Client}=require("@modelcontextprotocol/sdk/client/index.js");
 const {StreamableHTTPClientTransport}=require("@modelcontextprotocol/sdk/client/streamableHttp.js");
 const deadline=AbortSignal.timeout(TIMEOUT_MS);
 const client=new Client({name:"postal-balcao-reconciliation",version:"1.0.0"});
 const transport=new StreamableHTTPClientTransport(new URL(ENDPOINT),{
  requestInit:{headers:{Authorization:"Bearer "+token}},
  // Never follow redirects, send credentials to another origin, or attempt OAuth.
  fetch:(url,options={})=>{
   if(String(url)!==ENDPOINT)throw Error("MCP_ORIGIN");
   return fetchImpl(url,{...options,redirect:"error",
     signal:options.signal?AbortSignal.any([options.signal,deadline]):deadline});
  },
  reconnectionOptions:{maxReconnectionDelay:1000,initialReconnectionDelay:1000,reconnectionDelayGrowFactor:1,maxRetries:0}
 });
 try{
  await client.connect(transport,{signal:deadline,timeout:TIMEOUT_MS});
  return await client.callTool({name:"get_shipment",arguments:{package_id:id}},undefined,{signal:deadline,timeout:TIMEOUT_MS});
 }finally{await client.close().catch(()=>{});}
}
function createMcpReconciler({env=process.env,read=readRemoteShipment,now=Date.now}={}){
 let busy=false,nextAllowed=0;
 return async pkg=>{
  // Only enable after a separate MCP token and same-account identity have been
  // verified in read-only homologation; do not reuse store-API tokens.
  const token=String(env.CONECTENVIOS_MCP_TOKEN||"").trim();
  const storeToken=String(env.CONECTENVIOS_TOKEN||"").trim();
  if(env.CONECTENVIOS_MCP_MODE!=="READ_ONLY"||env.CONECTENVIOS_MCP_ACCOUNT_ACK!=="VERIFIED_SAME_ACCOUNT"||
    !token||!storeToken||token===storeToken||busy||now()<nextAllowed)return null;
  const id=numericId(pkg?.id??pkg?.package_id),expected=cents(pkg?.postal_service_price);
  if(id===null||expected===null)return null;
  busy=true;
  try{
   const result=parseShipment(await read(id,token),id,expected);
   if(result===null)nextAllowed=now()+COOLDOWN_MS;
   return result;
  }catch{
   nextAllowed=now()+COOLDOWN_MS;
   return null;
  }finally{busy=false;}
 };
}
const reconcilePackage=createMcpReconciler();
module.exports={createMcpReconciler,reconcilePackage,parseShipment,readRemoteShipment};
