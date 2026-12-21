const test=require('node:test'),assert=require('node:assert/strict');
const {withTransaction}=require('../database_transaction');
test('separate operations keep independent database connections',async()=>{
 const calls=[],released=[];let sequence=0;
 const pool={query(){throw Error('Queries cannot use the pool during a transaction');},async connect(){const id=++sequence;return{async query(sql){calls.push([id,sql]);return{rows:[]};},release(error){released.push([id,error]);}};}};
 await Promise.all([withTransaction(pool,async client=>{await client.query('credit');await client.query('ledger');}),withTransaction(pool,async client=>{await client.query('inventory');})]);
 assert.deepEqual(calls.filter(c=>c[0]===1).map(c=>c[1]),['BEGIN','credit','ledger','COMMIT']);
 assert.deepEqual(calls.filter(c=>c[0]===2).map(c=>c[1]),['BEGIN','inventory','COMMIT']);assert.equal(released.length,2);
});
test('rollback failure discards the connection without hiding the original business error',async()=>{
 const original=Error('ledger rejected'),rollback=Error('connection lost');let discard;
 const pool={async connect(){return{async query(sql){if(sql==='ROLLBACK')throw rollback;},release(error){discard=error;}};}};
 await assert.rejects(withTransaction(pool,()=>{throw original;}),e=>e===original);assert.equal(discard,rollback);
});
test('BEGIN and COMMIT failures do not leak connections',async()=>{
 for(const failAt of ['BEGIN','COMMIT']){const commands=[];let releases=0;
  const pool={async connect(){return{async query(sql){commands.push(sql);if(sql===failAt)throw Error(failAt);},release(){releases++;}};}};
  await assert.rejects(withTransaction(pool,async()=>{}),new RegExp(failAt));assert.equal(releases,1);
  assert.equal(commands.includes('ROLLBACK'),failAt==='COMMIT');
 }
});
