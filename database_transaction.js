"use strict";

// Uma transação precisa usar uma única conexão reservada, do BEGIN ao COMMIT.
// Libera a conexão também quando BEGIN/COMMIT falham; descarta-a se ROLLBACK falhar.
async function withTransaction(pool,work){
  const client=await pool.connect();
  let begun=false,releaseError;
  try{
    await client.query("BEGIN");begun=true;
    const result=await work(client);
    await client.query("COMMIT");begun=false;
    return result;
  }catch(error){
    if(begun){try{await client.query("ROLLBACK");}catch(rollbackError){releaseError=rollbackError;}}
    throw error;
  }finally{client.release(releaseError);}
}
module.exports={withTransaction};
