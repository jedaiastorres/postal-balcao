const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module');
const file=path.resolve(__dirname,'../ecommerce_connectors.js'),local=createRequire(file);
function connector(address,request){const module={exports:{}};vm.runInNewContext(fs.readFileSync(file,'utf8'),{module,exports:module.exports,require:name=>name==='dns'?{promises:{lookup:async()=>[{address,family:address.includes(':')?6:4}]}}:local(name),Buffer,URL,URLSearchParams,AbortSignal,fetch:request,Date,console},{filename:file});return module.exports;}
const args={storeUrl:'https://shop.example',consumerKey:'key',consumerSecret:'secret',perPage:77,status:'processing'};
test('WooCommerce preserves order status, limit and sorting in outgoing query parameters',async()=>{
 let called;const api=connector('93.184.216.34',async(url,options)=>{called={url:new URL(url),options};return{ok:true,status:200,json:async()=>[]};});await api.fetchWooOrders(args);
 assert.equal(called.url.searchParams.get('status'),'processing');assert.equal(called.url.searchParams.get('per_page'),'77');assert.equal(called.url.searchParams.get('orderby'),'date');assert.equal(called.url.searchParams.get('order'),'desc');assert.match(called.options.headers.authorization,/^Basic /);
});
test('redirects cannot forward store credentials to another origin',async()=>{
 let calls=0;const api=connector('93.184.216.34',async()=>{calls++;return{status:302,headers:{get:()=> 'https://other.example/collect'}};});await assert.rejects(api.fetchWooOrders(args),/outro domínio/);assert.equal(calls,1);
});
test('same-origin redirects keep query filters and remain authenticated',async()=>{
 const calls=[];const api=connector('93.184.216.34',async(url,options)=>{calls.push({url,options});return calls.length===1?{status:307,headers:{get:()=>'/orders?page=2&status=processing'}}:{ok:true,status:200,json:async()=>[]};});await api.fetchWooOrders(args);assert.equal(calls.length,2);assert.match(calls[1].url,/page=2&status=processing/);assert.equal(calls[1].options.headers.authorization,calls[0].options.headers.authorization);
});
test('private, shared, loopback and IPv4-mapped DNS results cannot receive credentials',async()=>{
 for(const address of ['127.0.0.1','10.0.0.1','100.64.0.1','169.254.169.254','::1','::ffff:127.0.0.1','::ffff:7f00:1','fe90::1','ff02::1']){let calls=0;const api=connector(address,async()=>{calls++;throw Error('must not fetch');});await assert.rejects(api.fetchWooOrders(args));assert.equal(calls,0,address);}
});
