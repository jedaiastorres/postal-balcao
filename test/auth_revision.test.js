const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const source=fs.readFileSync(require.resolve('../server'),'utf8');const part=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
test('valid password hashes work and malformed imported hashes fail closed',()=>{
 const ctx=vm.createContext({crypto,Buffer});vm.runInContext(part('function hashPassword','const loginAttempts'),ctx);
 const hash=ctx.hashPassword('senha-segura-de-teste');assert.ok(ctx.verifyPassword('senha-segura-de-teste',hash));assert.equal(ctx.verifyPassword('errada',hash),false);
 for(const value of ['pbkdf2$120000$salt$','pbkdf2$0$'+'a'.repeat(32)+'$'+'a'.repeat(64),'pbkdf2$999999999$'+'a'.repeat(32)+'$'+'a'.repeat(64),hash.slice(0,-1)+'z'])assert.equal(ctx.verifyPassword('qualquer',value),false);
});
test('login throttling has bounded keys and prunes expired entries',()=>{
 let now=1000;const ctx=vm.createContext({crypto,Date:{now:()=>now}});vm.runInContext(part('const loginAttempts','function requireRole'),ctx);
 const req={ip:'127.0.0.1'};for(let i=0;i<10000;i++){const rate=ctx.checkLoginRate(req,'user-'+i);assert.ok(rate.ok);assert.equal(rate.key.length,64);ctx.recordLoginFailure(rate.key);}
 assert.equal(ctx.checkLoginRate(req,'new-user').ok,false);ctx.recordLoginFailure('overflow');assert.equal(vm.runInContext('loginAttempts.size',ctx),10000);
 now+=16*60*1000;assert.ok(ctx.checkLoginRate(req,'new-user').ok);assert.equal(vm.runInContext('loginAttempts.size',ctx),0);
});
test('password/session version changes revoke old cookies using one fresh user/store query',async()=>{
 for(const scenario of [{version:0,active:true,allowed:true},{version:1,active:true,allowed:false},{version:0,active:false,allowed:false}]){
  let queries=0,forwarded=false,status=0;
  const ctx=vm.createContext({db:{getUserById:async()=>{queries++;return{active:true,role:'STORE_OWNER',store_id:'store',email:'user@test.local',session_version:scenario.version,store_active:scenario.active};},getStore:async()=>{throw Error('redundant query');}}});
  vm.runInContext(part('async function requireCurrentUser','function requireIntegrationAuth'),ctx);
  await ctx.requireCurrentUser({user:{userId:'user',role:'STORE_OWNER',storeId:'store',email:'user@test.local',sessionVersion:0}},{status(n){status=n;return this;},json(){return this;}},()=>{forwarded=true;});
  assert.equal(forwarded,scenario.allowed);assert.equal(queries,1);if(!forwarded)assert.equal(status,403);
 }
});
test('old bootstrap reset hashes cannot silently revert the master password on restart',async()=>{
 for(const enabled of [false,true]){let updates=0;const ctx=vm.createContext({process:{env:{NODE_ENV:'test'}},SESSION_SECRET:'test-secret',APP_USER:'master@test.local',ADMIN_PASSWORD_RESET_HASH:'pbkdf2$configured',ADMIN_PASSWORD_RESET_ON_BOOT:enabled,db:{findUserByEmail:async()=>({id:'master'}),updateUser:async()=>{updates++;}},console:{log(){}}});
 vm.runInContext(part('async function ensureBootstrapAdmin','async function seedDefaultCatalog'),ctx);await ctx.ensureBootstrapAdmin();assert.equal(updates,enabled?1:0);}
});
