"use strict";
// One bounded queue for both workers; the existing PostgreSQL pending orders
// remain the durable queue. No second service, Redis, or background browser.
const LEASE_SECONDS=120;
const MAX_QUEUE=16;
function budgetConfig(env){
 const start=Date.parse(env.CONECTENVIOS_BROWSER_BUDGET_START||"");
 const end=Date.parse(env.CONECTENVIOS_BROWSER_BUDGET_END||"");
 const seconds=Number(env.CONECTENVIOS_BROWSER_BUDGET_SECONDS||0);
 const valid=Number.isFinite(start)&&Number.isFinite(end)&&end>start&&end-start<=32*86400000&&
   Number.isSafeInteger(seconds)&&seconds>=LEASE_SECONDS&&seconds<=(end-start)/1000;
 return valid?{start,end,seconds}:null;
}
const schema=`CREATE TABLE IF NOT EXISTS conectenvios_browser_budget (
 period_start TIMESTAMPTZ PRIMARY KEY, period_end TIMESTAMPTZ NOT NULL,
 reserved_seconds INTEGER NOT NULL CHECK(reserved_seconds>=0),
 CHECK(period_end>period_start)
)`;
async function reserveLease(client,budget){
 if(!budget)return false;
 // Caller holds account-wide advisory lock. No overlap or reset by changing
 // dates inside the same billing cycle. Reservations are never refunded.
 const {rows}=await client.query(`INSERT INTO conectenvios_browser_budget(period_start,period_end,reserved_seconds)
 SELECT $1::timestamptz,$2::timestamptz,$3::int
 WHERE now()>=$1::timestamptz AND now()+($3::int * interval '1 second')<=$2::timestamptz AND $3::int<=$4::int
 AND NOT EXISTS(SELECT 1 FROM conectenvios_browser_budget
   WHERE period_start<$2::timestamptz AND period_end>$1::timestamptz
   AND (period_start<>$1::timestamptz OR period_end<>$2::timestamptz))
 ON CONFLICT(period_start) DO UPDATE SET reserved_seconds=conectenvios_browser_budget.reserved_seconds+$3::int
 WHERE conectenvios_browser_budget.period_end=$2::timestamptz
 AND conectenvios_browser_budget.reserved_seconds+$3::int<=$4::int
 RETURNING reserved_seconds`,[new Date(budget.start).toISOString(),new Date(budget.end).toISOString(),LEASE_SECONDS,budget.seconds]);
 return rows.length===1;
}
function createBrowserQueue({pool,budget,openSession,run,reserve=reserveLease,leaseMs=LEASE_SECONDS*1000,onLease=()=>{}}){
 const pending=[];
 let running=false, poisoned=false;
 async function drain(){
  if(running||!pending.length)return;
  running=true;
  let client,locked=false,broken=false,session,timer,expired=false,closing,usedLease=false,startedAt=0;
  const close=async()=>{
   clearTimeout(timer);
   if(closing)return closing;
   if(session){const s=session;session=null;closing=Promise.resolve().then(()=>s.close()).catch(()=>{poisoned=true;}).finally(()=>{try{onLease({elapsedMs:Date.now()-startedAt,reservedSeconds:LEASE_SECONDS,closed:!poisoned});}catch{}});}
   return closing;
  };
  const getPage=async()=>{
   if(poisoned||expired)throw Error("BROWSER_LEASE_EXPIRED");
   if(session)return session.page;
   if(usedLease)throw Error("BROWSER_LEASE_EXPIRED");
   if(!await reserve(client,budget))throw Error("BROWSER_BUDGET_EXHAUSTED");
   usedLease=true;startedAt=Date.now();
   // Start the wall-clock limit before opening Chromium. The actual launch
   // also has its own bounded timeout; never reopen this lease on failure.
   timer=setTimeout(()=>{expired=true;void close();},leaseMs);
   timer.unref?.();
   session=await openSession();
   if(expired){await close();throw Error("BROWSER_LEASE_EXPIRED");}
   return session.page;
  };
  try{
   if(poisoned){while(pending.length)pending.shift().resolve({status:"BROWSER_STOPPED"});return;}
   client=await pool.connect();
   const r=await client.query("SELECT pg_try_advisory_lock(76013491,1) AS locked");
   locked=r.rows[0]?.locked===true;
   if(!locked){while(pending.length)pending.shift().resolve({status:"ACCOUNT_BUSY"});return;}
   // Stop admission when the current lease expires; already-claimed carts are
   // reconciled by the journal, never clicked a second time.
   while(pending.length&&!expired&&!poisoned){
    const job=pending.shift();
    try{job.resolve(await run(job.input,getPage));}
    catch{job.resolve({status:"INSPECTION_PENDING"});}
   }
   while(pending.length)pending.shift().resolve({status:"BROWSER_DEFERRED"});
  }catch{while(pending.length)pending.shift().resolve({status:"INSPECTION_PENDING"});}
  finally{
   await close();
   if(locked)try{await client.query("SELECT pg_advisory_unlock(76013491,1)");}catch{broken=true;}
   if(client)client.release(broken);
   running=false;
   if(pending.length)void drain();
  }
 }
 return {enqueue(input){
   if(pending.length>=MAX_QUEUE)return Promise.resolve({status:"QUEUE_FULL"});
   return new Promise(resolve=>{pending.push({input,resolve});void drain();});
 }};
}
module.exports={createBrowserQueue,budgetConfig,reserveLease,schema,LEASE_SECONDS};
