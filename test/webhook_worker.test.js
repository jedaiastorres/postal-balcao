const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require.resolve('../server'),'utf8');
test('webhook timer and arrival notification share one running processor per process',async()=>{
 let scans=0,handled=0,release;const wait=new Promise(resolve=>{release=resolve;});
 const ctx=vm.createContext({process:{env:{DATABASE_URL:'test'}},db:{getPendingWebhookEvents:async()=>{scans++;await wait;return[{id:'pending'}];}},processAsaasWebhookEvent:async()=>{handled++;},console});
 vm.runInContext(source.slice(source.indexOf('let processingAsaasEvents'),source.indexOf('app.get("/health"')),ctx);
 const first=ctx.processPendingAsaasEvents();await ctx.processPendingAsaasEvents();assert.equal(scans,1);release();await first;assert.equal(handled,1);
 await ctx.processPendingAsaasEvents();assert.equal(scans,2);assert.equal(handled,2);
});
test('webhook scan failure releases the processing guard for the next attempt',async()=>{
 let calls=0;const ctx=vm.createContext({process:{env:{DATABASE_URL:'test'}},db:{getPendingWebhookEvents:async()=>{calls++;throw Error('temporary failure');}},console:{error(){}}});
 vm.runInContext(source.slice(source.indexOf('let processingAsaasEvents'),source.indexOf('app.get("/health"')),ctx);await ctx.processPendingAsaasEvents();await ctx.processPendingAsaasEvents();assert.equal(calls,2);
});
