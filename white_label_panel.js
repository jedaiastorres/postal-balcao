"use strict";
const {randomUUID}=require("node:crypto");
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function invalid(message){throw Object.assign(new Error(message),{status:400});}
async function init(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS wl_stock_entries(
   id UUID PRIMARY KEY,carrier_id UUID NOT NULL REFERENCES white_label_carriers(id),
   point_id UUID,account_id UUID NOT NULL,product_id UUID NOT NULL,
   quantity numeric(12,3) NOT NULL CHECK(quantity>0),lot text,note text,
   request_id UUID NOT NULL,created_at timestamptz DEFAULT now(),
   UNIQUE(carrier_id,request_id),FOREIGN KEY(carrier_id,point_id) REFERENCES wl_points(carrier_id,id))`);
}
async function inventory(pool,carrier,point){
 if(point&&!uuid.test(point))invalid("Unidade inválida.");
 const args=[carrier,point||null];
 const products=await pool.query(`SELECT c.id,c.name,c.unit_price,coalesce(sum(e.quantity),0) AS quantity
   FROM catalog_items c LEFT JOIN wl_stock_entries e ON e.product_id=c.id
   AND e.carrier_id=$1 AND e.point_id IS NOT DISTINCT FROM $2::uuid
   WHERE c.item_type='PRODUCT' AND c.active AND c.track_stock GROUP BY c.id ORDER BY c.name`,args);
 const history=await pool.query(`SELECT e.created_at,c.name,e.quantity,e.lot,e.note FROM wl_stock_entries e
   JOIN catalog_items c ON c.id=e.product_id WHERE e.carrier_id=$1 AND e.point_id IS NOT DISTINCT FROM $2::uuid
   ORDER BY e.created_at DESC LIMIT 100`,args);
 return {products:products.rows,entries:history.rows};
}
async function receive(pool,wl,body){
 const {product,point,requestId,quantity}=body;
 if(!uuid.test(product)||!uuid.test(requestId)||(point&&!uuid.test(point))||
    !/^\d{1,9}(\.\d{1,3})?$/.test(String(quantity))||!(Number(quantity)>0))invalid("Confira o produto, a unidade e a quantidade.");
 const args=[randomUUID(),wl.carrier.id,point||null,wl.account.id,product,quantity,
   String(body.lot||"").trim().slice(0,80),String(body.note||"").trim().slice(0,250),requestId];
 const result=await pool.query(`INSERT INTO wl_stock_entries(id,carrier_id,point_id,account_id,product_id,quantity,lot,note,request_id)
   SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9 WHERE EXISTS(SELECT 1 FROM catalog_items WHERE id=$5
    AND active AND item_type='PRODUCT' AND track_stock)
   AND ($3::uuid IS NULL OR EXISTS(SELECT 1 FROM wl_points WHERE id=$3 AND carrier_id=$2 AND active))
   AND EXISTS(SELECT 1 FROM white_label_carriers WHERE id=$2 AND operational_enabled)
   ON CONFLICT(carrier_id,request_id) DO NOTHING RETURNING id`,args);
 if(!result.rows.length)invalid("Entrada duplicada ou indisponível. Atualize o estoque.");
 return {ok:true};
}
async function report(pool,carrier,q){
 const date=/^\d{4}-\d{2}-\d{2}$/;
 if(!date.test(q.from)||!date.test(q.to)||q.from>q.to||(q.point&&!uuid.test(q.point)))invalid("Confira o intervalo e o ponto.");
 const result=await pool.query(`SELECT (w.paid_at AT TIME ZONE 'America/Sao_Paulo')::date::text AS day,
   w.snapshot->'allocation'->>'carrier' AS carrier,w.snapshot->'allocation'->>'name' AS service,
   w.snapshot->'recipient'->>'city' AS city,p.name AS point,w.status,
   w.snapshot->'sender'->>'name' AS customer,COALESCE(w.snapshot->>'method','PIX') AS method,count(*)::int AS count,
   sum((w.snapshot->'rate'->>'precoVenda')::numeric) AS gross,
   sum((w.snapshot->'allocation'->>'masterShare')::numeric) AS earnings,
   sum((w.snapshot->'allocation'->>'pointShare')::numeric) AS share
   FROM wl_postings w LEFT JOIN wl_points p ON p.id=w.point_id AND p.carrier_id=w.carrier_id
   WHERE w.carrier_id=$1 AND w.payment_id IS NOT NULL AND w.paid_at >= ($2::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
   AND w.paid_at < (($3::date+1)::timestamp AT TIME ZONE 'America/Sao_Paulo')
   AND ($4::uuid IS NULL OR w.point_id=$4)
   GROUP BY 1,2,3,4,5,6,7,8 ORDER BY 1 DESC`,[carrier,q.from,q.to,q.point||null]);
 return {rows:result.rows};
}
function register({app,pool,authenticate,wlMaster,password,operational,safeError,lookupFiscalDocument}){
 const master=[authenticate,wlMaster,password];
 const handle=fn=>async(req,res)=>{
   res.setHeader("Cache-Control","private,no-store");
   try{res.json(await fn(req));}catch(e){safeError(res,e,"Não foi possível atualizar o painel.");}
 };
 app.get("/api/wl/referrals",...master,handle(async req=>(await pool.query(`SELECT c.name,count(w.id)::int AS count
   FROM wl_clients c LEFT JOIN wl_postings w ON c.carrier_id=w.carrier_id AND w.snapshot->>'clientId'=c.id::text
   AND w.status='ISSUED' AND w.point_id IS NOT DISTINCT FROM c.point_id
   WHERE c.carrier_id=$1 AND c.point_id IS NOT NULL GROUP BY c.id ORDER BY c.name`,[req.wl.carrier.id])).rows));
 app.get("/api/wl/report",...master,handle(req=>report(pool,req.wl.carrier.id,req.query)));
 app.get("/api/wl/inventory",...master,handle(req=>inventory(pool,req.wl.carrier.id,req.query.point)));
 app.post("/api/wl/inventory",...master,operational,handle(req=>receive(pool,req.wl,req.body)));
 app.post("/api/wl/fiscal-lookup",authenticate,password,async(req,res)=>{
   if(!lookupFiscalDocument||!req.wl.carrier.cnpj)return res.status(403).json({error:"Use o XML autorizado."});
   return lookupFiscalDocument(req,res,req.wl.carrier.cnpj);
 });
}
module.exports={register,init,receive,inventory,report};
