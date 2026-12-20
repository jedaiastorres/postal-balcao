"use strict";

// Habilitação individual apenas das postagens integradas.
function capabilities(carrier){
  const enabled=carrier.operational_enabled===true && carrier.posting_pix===true && carrier.status==="DRAFT";
  return {
    operationalEnabled:carrier.operational_enabled===true,
    financialEnabled:enabled,
    shippingEnabled:enabled,
    paymentEnabled:enabled
  };
}
function requireOperational(req,res,next){
  if(!capabilities(req.wl.carrier).operationalEnabled)
    return res.status(403).json({error:"O MASTER Postal ainda não liberou novas operações desta transportadora."});
  return next();
}
async function setOperational(pool,id,enabled,actorId){
  if(typeof enabled!=="boolean")
    throw Object.assign(new Error("Informe habilitação operacional verdadeira ou falsa."),{status:400});
  const {rows}=await pool.query(
    `UPDATE white_label_carriers SET operational_enabled=$2,posting_pix=posting_pix AND $2,
      operational_changed_by=$3,operational_changed_at=NOW(),updated_at=NOW()
      WHERE id=$1 AND status='DRAFT' RETURNING *`,[id,enabled,actorId]);
  return rows[0]||null;
}
module.exports={capabilities,requireOperational,setOperational};
