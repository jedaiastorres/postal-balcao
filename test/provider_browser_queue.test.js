"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {createBrowserQueue,budgetConfig,reserveLease}=require("../provider_browser_queue");
const tick=()=>new Promise(r=>setImmediate(r));
function fixture(options={}){
 let opens=0,closes=0,reservations=0,active=0,max=0,locks=0,unlocks=0;
 const processed=[];
 const client={async query(sql){if(sql.includes("try_advisory")){locks++;return {rows:[{locked:options.locked!==false}]};}unlocks++;return {rows:[]};},release(){}};
 const q=createBrowserQueue({pool:{connect:async()=>client},budget:{},
  reserve:async()=>{reservations++;return options.admit!==false;},
  openSession:async()=>{opens++;return {page:{},close:async()=>{closes++;}};},
  run:async(p,getPage)=>{
   active++;max=Math.max(active,max);
   try{if(!p.paid)await getPage();await tick();if(!p.paid&&p.twice)await getPage();processed.push(p.source);return {status:"OK"};}
   finally{active--;}
  }});
 return {q,processed,counts:()=>({opens,closes,reservations,max,locks,unlocks})};
}
test("fila compartilhada serializa Balcão e White Label; reusa sessão e fecha ao esvaziar",async()=>{
 const f=fixture();
 const results=await Promise.all([f.q.enqueue({source:"BALCAO",twice:true}),f.q.enqueue({source:"WHITE_LABEL"})]);
 assert.deepEqual(results,[{status:"OK"},{status:"OK"}]);await tick();
 assert.deepEqual(f.processed,["BALCAO","WHITE_LABEL"]);
 assert.deepEqual(f.counts(),{opens:1,closes:1,reservations:1,max:1,locks:1,unlocks:1});
});
test("carrinho já pago não abre navegador nem reserva tempo",async()=>{
 const f=fixture();await f.q.enqueue({paid:true});await tick();
 assert.equal(f.counts().opens,0);assert.equal(f.counts().reservations,0);
});
test("limite financeiro esgotado impede navegador",async()=>{
 const f=fixture({admit:false});assert.equal((await f.q.enqueue({})).status,"INSPECTION_PENDING");await tick();
 assert.equal(f.counts().opens,0);assert.equal(f.counts().reservations,1);
});
test("réplica sem trava não inicia navegador",async()=>{
 const f=fixture({locked:false});assert.equal((await f.q.enqueue({})).status,"ACCOUNT_BUSY");await tick();
 assert.equal(f.counts().opens,0);assert.equal(f.counts().reservations,0);
});
test("orçamento sem datas e zero segundos é desabilitado",()=>{
 assert.equal(budgetConfig({}),null);
 assert.equal(budgetConfig({CONECTENVIOS_BROWSER_BUDGET_START:"2026-12-09",CONECTENVIOS_BROWSER_BUDGET_END:"2027-01-09",CONECTENVIOS_BROWSER_BUDGET_SECONDS:"0"}),null);
});
test("reserva atômica usa período, limite e 120s fixos",async()=>{
 const b=budgetConfig({CONECTENVIOS_BROWSER_BUDGET_START:"2026-12-09",CONECTENVIOS_BROWSER_BUDGET_END:"2027-01-09",CONECTENVIOS_BROWSER_BUDGET_SECONDS:"240"});
 let args;
 const client={query:async(sql,p)=>{args=p;assert.match(sql,/ON CONFLICT/);assert.match(sql,/reserved_seconds\+\$3::int<=\$4::int/);return {rows:[]};}};
 assert.equal(await reserveLease(client,b),false);assert.deepEqual(args,["2026-12-09T00:00:00.000Z","2027-01-09T00:00:00.000Z",120,240]);
});
test("lease expira e fecha navegador; novos acessos na mesma operação ficam bloqueados",async()=>{
 let closed=0,opened=0;
 const client={query:async()=>({rows:[{locked:true}]}),release(){}};
 const q=createBrowserQueue({pool:{connect:async()=>client},budget:{},reserve:async()=>true,
   leaseMs:15,openSession:async()=>{opened++;return {page:{},close:async()=>{closed++;}};},
   run:async(p,getPage)=>{await getPage();await new Promise(r=>setTimeout(r,35));await assert.rejects(getPage,/EXPIRED/);return {status:"EXPIRED"};}});
 assert.equal((await q.enqueue({})).status,"EXPIRED");await tick();
 assert.equal(opened,1);assert.equal(closed,1);
});
let PGlite;
try{({PGlite}=require("@electric-sql/pglite"));}catch{}
test("PostgreSQL em memória: teto persistente, período sobreposto e expirado",{skip:!PGlite},async()=>{
 const db=new PGlite(),{schema}=require("../provider_browser_queue");
 try{
  await db.exec(schema);
  const now=Date.now(),b={start:now-3600000,end:now+3600000,seconds:240};
  assert.equal(await reserveLease(db,b),true);
  assert.equal(await reserveLease(db,b),true);
  assert.equal(await reserveLease(db,b),false);
  assert.equal(await reserveLease(db,{...b,start:b.start+1000}),false);
  assert.equal(await reserveLease(db,{start:now-7200000,end:now-3600001,seconds:240}),false);
  const result=await db.query("SELECT reserved_seconds FROM conectenvios_browser_budget");
  assert.equal(result.rows[0].reserved_seconds,240);
 }finally{await db.close();}
});
