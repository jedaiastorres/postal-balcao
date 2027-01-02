"use strict";
const {matchedProof,verifyExternal}=require("./white_label_wallet");
const {declaredExtra}=require("./provider_quote");
const {randomUUID}=require("node:crypto");
const {correctedParty,validateDeclaration}=require("./shipment_corrections");
const {validateKey}=require("./fiscal_lookup");
const {allocateCommission}=require("./white_label_clients");
const {requireOperational}=require("./white_label_activation");
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const cents=n=>Math.round(Number(n)*100);
const fail=(message,status=409)=>{throw Object.assign(new Error(message),{status});};
const https=value=>/^https:\/\//i.test(value||"")?value:"";
async function init(pool){
 await pool.query(`
 ALTER TABLE white_label_carriers ADD COLUMN IF NOT EXISTS posting_pix BOOLEAN NOT NULL DEFAULT FALSE,
 ADD COLUMN IF NOT EXISTS external_wallet_proof JSONB,
 ADD COLUMN IF NOT EXISTS posting_actor TEXT, ADD COLUMN IF NOT EXISTS posting_changed TIMESTAMPTZ;
 CREATE TABLE IF NOT EXISTS wl_postings(
 id UUID PRIMARY KEY, carrier_id UUID NOT NULL REFERENCES white_label_carriers(id),
 point_id UUID, account_id UUID NOT NULL, snapshot JSONB NOT NULL,
 status TEXT NOT NULL, checkout_id TEXT UNIQUE, checkout_url TEXT, payment_id TEXT UNIQUE,
 cart_id TEXT UNIQUE, tracking TEXT, label TEXT, created_at TIMESTAMPTZ DEFAULT now(),
 updated_at TIMESTAMPTZ DEFAULT now(), paid_at TIMESTAMPTZ,
 FOREIGN KEY(carrier_id,point_id) REFERENCES wl_points(carrier_id,id));
 ALTER TABLE wl_postings ADD COLUMN IF NOT EXISTS declaration_url TEXT;
 ALTER TABLE wl_postings ADD COLUMN IF NOT EXISTS provider_paid BOOLEAN;
 ALTER TABLE wl_postings ADD COLUMN IF NOT EXISTS provider_package_id TEXT;
 CREATE INDEX IF NOT EXISTS wl_postings_scope ON wl_postings(carrier_id,point_id,created_at DESC);
 CREATE INDEX IF NOT EXISTS wl_postings_pending ON wl_postings(status,updated_at);`);
}
function packageItem(s){
 const {args:a,rate:r}=s;
 const item={name:("Frete "+s.id).slice(0,120),type:"box",weight:a.weight,
   width:a.width,length:a.length,height:a.height,extra_notify:true,extra_in_hand:false,
   ...(s.quotedDeclaredValue===true ? declaredExtra(a.declaredValue) : {}),
   postal_company_id:r.postalCompanyId,postal_service_name:r.providerServiceName};
 for(const [prefix,party] of [["addr_from_",s.sender],["addr_to_",s.recipient]])
   for(const key of ["name","phone","document","cep","address","number","neighborhood","complement"])
     item[prefix+key]=party[key]||"";
 if(s.invoice)item.receipt=s.invoice;
 else item.declaration=s.items;
 return item;
}
const {safeCents:checkoutCents}=require("./provider_browser_checkout");
const {methods,amounts,preview,verified}=require("./white_label_payment");
function create({pool,asaas,ready,quote,provider,parseCart,readLabel,refreshCart,fetchExistingLabels,hybridCheckout}){
 // Short-lived opaque offers. Losing this cache only requires a new quotation.
 const offers=new Map();
 function offer(wl,args,option,rate,pointId,clientId,commission,quotePercent){
   const {carrier:c,account:u}=wl;
   if(u.must_change_password||!rate?.providerServiceName||
      !(rate.postalCompanyId>0)||rate.precoVenda!==option.total||
      !(rate.providerCost>0&&rate.comissaoParceiro>=0&&
        cents(rate.providerCost)+cents(rate.comissaoParceiro)<=cents(rate.precoVenda)))return;
   const allocation=allocateCommission(option,commission,true);
   const payments={};
   for(const method of methods){
     try{payments[method]=preview({rate,allocation,pointId},method,asaas);}
     catch{ /* Um método sem tarifa válida não bloqueia os demais. */ }
   }
   const price=payments.PIX;
   if(!price)return;
   // Sem autorização financeira, apenas a prévia, sem identificador utilizável.
   if(!c.operational_enabled||!c.posting_pix||!ready()||!uuid.test(c.asaas_wallet_id)||!(args.declaredValue>0))
     return {payments};
   const id=randomUUID();
   if(offers.size>=10000)offers.delete(offers.keys().next().value);
   offers.set(id,{id,args,rate,quotedDeclaredValue:true,pointId,clientId:clientId||null,carrier:c.id,actor:u.id,
     allocation,wallet:c.asaas_wallet_id,
     // percent confere o contrato no banco. quotePercent refaz a tarifa original.
     quotePercent,percent:Number(c.integrated_commission_percent),expires:Date.now()+600000});
   return {id,total:price.total,fee:price.fee,payments,origin:args.origin,destination:args.destination,
     declared:args.declaredValue,weight:args.weight};
 }
 async function fresh(s){
   let rates;
   try{rates=await quote(s.quotedDeclaredValue ? s.args : {...s.args,declaredValue:0},s.quotePercent ?? s.percent);}catch{fail("Não foi possível confirmar a tarifa. Tente novamente.",503);}
   return rates.some(r=>["postalCompanyId","providerServiceName","providerCost","precoVenda","comissaoParceiro","codigoServico"]
     .every(k=>r[k]===s.rate[k]));
 }
 const allowed=`EXISTS(SELECT 1 FROM white_label_carriers c
   WHERE c.id=$2 AND c.operational_enabled AND c.posting_pix AND c.status='DRAFT'
   AND c.asaas_wallet_id=$3 AND c.integrated_commission_percent=$4
   AND NOT EXISTS(SELECT 1 FROM white_label_carriers WHERE id<>$2 AND lower(asaas_wallet_id)=lower($3))
   AND ($5::uuid IS NULL OR EXISTS(SELECT 1 FROM wl_points WHERE id=$5 AND carrier_id=c.id AND active))
   AND ($6::uuid IS NULL OR EXISTS(SELECT 1 FROM wl_clients WHERE id=$6 AND carrier_id=c.id AND point_id IS NOT DISTINCT FROM $5 AND active)))`;
 const params=s=>[s.id,s.carrier,s.wallet,s.percent,s.pointId,s.clientId];
 async function checkout(wl,body){
   const offerData=offers.get(body.id);
   const s=offerData&&{...offerData,method:body.method===undefined?"PIX":body.method};
   if(!s||s.expires<Date.now()||s.actor!==wl.account.id||s.carrier!==wl.carrier.id||
      (wl.account.role==="WL_OPERATOR"&&wl.account.point_id!==s.pointId))
     fail("Cotação expirada ou indisponível. Cote novamente.");
   if(!ready()||!wl.carrier.posting_pix||!wl.carrier.operational_enabled)fail("Postagem bloqueada.",403);
   const {base,split}=amounts(s,s.method);
   const payment=preview(s,s.method,asaas);
   s.total=payment.total;
   s.checkoutTotal=payment.checkoutTotal;
   if(body.total!==s.total||(s.method==="DINHEIRO"&&body.checkoutTotal!==s.checkoutTotal))
     fail("Confira os valores e a forma de pagamento.");
   const sender=correctedParty({cep:s.args.origin},body.sender,"remetente");
   const recipient=correctedParty({cep:s.args.destination},body.recipient,"destinatário");
   const invoice=body.invoice?validateKey(String(body.invoice).trim()):null;
   if(!invoice&&body.items!==undefined&&(!Array.isArray(body.items)||!body.items.length||body.items.length>50))
     fail("Informe de 1 a 50 itens na declaração.",400);
   const items=invoice?[]:body.items?body.items.map(item=>{
     const value=Number(item?.value);
     if(!(value>0))fail("Informe o valor unitário de cada item.",400);
     return {description:String(item?.description||"").trim(),quantity:Number(item?.quantity),value};
   }):[{description:String(body.description||"").trim(),quantity:1,value:s.args.declaredValue}];
   validateDeclaration({package:s.args},items,invoice);
   if(!await validWallet(wl.carrier)||s.wallet!==wl.carrier.asaas_wallet_id)fail("Carteira sem validação da titularidade.");
   if(!await fresh(s))fail("Tarifa alterada. Cote novamente.");
   const result=await pool.query(`INSERT INTO wl_postings(id,carrier_id,point_id,account_id,snapshot,status)
    SELECT $1,$2,$5,$7,$8,'CREATING' WHERE ${allowed} ON CONFLICT(id) DO NOTHING RETURNING id`,
    [...params(s),s.actor,JSON.stringify({...s,sender,recipient,invoice,items})]);
   if(!result.rows.length)fail("Solicitação já utilizada ou pausada. Consulte o histórico.");
   offers.delete(s.id);
   try{
     const cash=s.method==="DINHEIRO";
     const checkout=await asaas.createCheckout({orderId:s.id,whiteLabelCode:wl.carrier.code,
       billingType:cash?"PIX":s.method,amount:base,
       itemName:(cash?"Repasse do frete ":"Frete ")+s.id.slice(0,8),
       partnerWalletId:split?s.wallet:null,partnerCommission:split});
     if(!checkout.id||!https(checkout.url)||checkout.grossAmount!==s.checkoutTotal)throw Error();
     await pool.query("UPDATE wl_postings SET status='WAITING',checkout_id=$2,checkout_url=$3,updated_at=now() WHERE id=$1",
       [s.id,checkout.id,checkout.url]);
     return {id:s.id,url:checkout.url};
   }catch{
     await review(s.id,"CREATING");
     fail("Checkout sem confirmação. Consulte a Postal antes de repetir.",503);
   }
 }
 async function review(id,status){
   await pool.query("UPDATE wl_postings SET status='REVIEW',updated_at=now() WHERE id=$1 AND status=$2",[id,status]);
 }
 async function event(checkoutId,type){
   const status={CHECKOUT_PAID:"VERIFY",CHECKOUT_EXPIRED:"EXPIRED",CHECKOUT_CANCELED:"CANCELED"}[type];
   if(!status)return false;
   const {rows}=await pool.query(`UPDATE wl_postings SET status=CASE WHEN status='WAITING' THEN $2 ELSE status END
     WHERE checkout_id=$1 RETURNING id`,[checkoutId,status]);
   return !!rows.length;
 }
 async function reconcile(row){
   const s=row.snapshot;
   const payments=await asaas.asaasFetch("/payments?checkoutSession="+encodeURIComponent(row.checkout_id),{method:"GET"});
   if(!payments.data?.length)return;
   const p=payments.data[0];
   if(payments.hasMore||payments.data.length!==1||!verified(p,s,row.checkout_id)){
     if(!payments.hasMore&&payments.data.length===1&&!p.deleted&&!p.chargeback&&!p.refunds?.length&&
       (["PENDING","AWAITING_RISK_ANALYSIS","AUTHORIZED"].includes(p.status)||
       (p.status==="CONFIRMED"&&s.method!=="CARTAO")||
       (["RECEIVED","CONFIRMED"].includes(p.status)&&p.split?.[0]?.status==="PENDING")))return;
     return review(s.id,row.status);
   }
   if(row.status==="WAITING"){
     const moved=await pool.query("UPDATE wl_postings SET status='VERIFY' WHERE id=$1 AND status='WAITING' AND checkout_id=$2 RETURNING id",[row.id,row.checkout_id]);
     if(!moved.rows.length)return;
   }
   if(!await fresh(s))return review(s.id,"VERIFY");
   // Only the winner may POST. Neither timeout nor restart can repeat a cart.
   const claim=await pool.query(`UPDATE wl_postings SET status=CASE WHEN ${allowed} THEN 'SENDING' ELSE 'REVIEW' END,
     payment_id=$7,paid_at=now(),updated_at=now() WHERE id=$1 AND carrier_id=$2 AND status='VERIFY' RETURNING status`,[...params(s),p.id]);
   if(claim.rows[0]?.status!=="SENDING")return;
   try{
     const result=await provider("/cart",{method:"POST",body:JSON.stringify({package:[packageItem(s)]}),timeout:45000});
     await saveCart(s.id,result,"SENDING");
   }catch{await review(s.id,"SENDING");}
 }
 async function saveCart(id,result,from,expected){
   if(result.data?.error===true)throw Error();
   const raw=result.data?.data||result.data;
   const cart=expected&&refreshCart?await refreshCart(raw,expected):parseCart(raw);
   if(!cart.cartId||(expected&&String(cart.cartId)!==expected))throw Error();
   const label=https(cart.labelA6Url)||https(cart.labelA4Url);
   const done=cart.ready&&label&&cart.providerPaid!==false;
   await pool.query(`UPDATE wl_postings SET status=$2,cart_id=$3,tracking=$4,label=$5,provider_paid=COALESCE($8,provider_paid),provider_package_id=COALESCE(provider_package_id,$9),declaration_url=COALESCE($7,declaration_url),updated_at=now()
     WHERE id=$1 AND status=$6`,[id,done?"ISSUED":"CART",String(cart.cartId),cart.trackingCode||"",done?label:cart.pdfReady?https(cart.volumes?.[0]?.printUrl):null,from,https(cart.declarationUrl)||null,done?true:cart.providerPaid??null,from==="SENDING"&&cart.volumes?.length===1?String(cart.volumes[0].packageId||"")||null:null]);
 }
 async function settleProviderCart(row){
   if(!hybridCheckout?.eligible(row.paid_at)||!ready()||asaas.isSandbox()||row.provider_paid===true||
      !row.payment_id||!row.checkout_id||!row.provider_package_id)return;
   const s=row.snapshot;
   if(s.id!==row.id||s.carrier!==row.carrier_id||(s.pointId||null)!==(row.point_id||null)||s.actor!==row.account_id)return;
   const expected=checkoutCents(s.rate?.providerCost);
   if(!expected)return;
   const current=await pool.query(`SELECT id FROM wl_postings WHERE id=$1 AND carrier_id=$2 AND status='CART' AND ${allowed}`,params(s));
   if(current.rows.length!==1)return;
   const payments=await asaas.asaasFetch("/payments?checkoutSession="+encodeURIComponent(row.checkout_id),{method:"GET"});
   if(payments.hasMore||payments.data?.length!==1||payments.data[0].id!==row.payment_id||!verified(payments.data[0],s,row.checkout_id))return;
   const result=await hybridCheckout.process({accountScope:"postal-conectenvios",source:"WHITE_LABEL",
     orderId:String(row.id),cartId:String(row.cart_id),packageIds:[row.provider_package_id],
     expectedTotalCents:expected,paidAt:row.paid_at,customerPaymentConfirmed:true,isSimulation:false});
   console.log("WL_CONECTENVIOS_HYBRID",row.id,result.status);
 }
 let running=false;
 async function worker(){
   if(running||!pool||!ready())return;
   running=true;
   try{
     await pool.query("UPDATE wl_postings SET status='REVIEW' WHERE status IN ('SENDING','CREATING') AND updated_at<now()-interval '10 minutes'");
     const {rows}=await pool.query(`SELECT * FROM wl_postings WHERE status='VERIFY' OR (status='WAITING' AND checkout_id IS NOT NULL AND updated_at<now()-interval '45 seconds' AND created_at>now()-interval '2 days') OR
       (status='CART' AND updated_at<now()-interval '75 seconds' AND paid_at>now()-interval '7 days')
       OR (status='ISSUED' AND declaration_url IS NULL AND snapshot->>'invoice' IS NULL
         AND updated_at<now()-interval '5 minutes' AND paid_at>now()-interval '7 days')
       ORDER BY updated_at LIMIT 10`);
     for(const row of rows){
       await pool.query("UPDATE wl_postings SET updated_at=now() WHERE id=$1",[row.id]);
       try{
         if(row.status==="VERIFY"||row.status==="WAITING")await reconcile(row);
         else {
           if(row.status==="CART")try{await settleProviderCart(row);}catch{console.warn("WL_HYBRID_PENDING",row.id);}
           const result=await provider("/cart/"+encodeURIComponent(row.cart_id),{method:"GET"});
           if(row.status==="CART")await saveCart(row.id,result,"CART",row.cart_id);
           else if(!result.data?.error){
             const raw=result.data?.data||result.data;
             const cart=refreshCart?await refreshCart(raw,row.cart_id):parseCart(raw);
             if(String(cart.cartId)===row.cart_id&&https(cart.declarationUrl))
               await pool.query("UPDATE wl_postings SET declaration_url=$2 WHERE id=$1 AND status='ISSUED'",[row.id,cart.declarationUrl]);
           }
         }
       }catch{console.warn("WL_POSTING_PENDING",row.id);}
     }
   }finally{running=false;}
 }
 const scope=wl=>[wl.carrier.id,wl.account.role==="WL_MASTER",wl.account.point_id||null];
 const scoped="carrier_id=$1 AND ($2::boolean OR point_id=$3)";
 async function list(wl,page=0,scan=""){
   const {rows}=await pool.query(`SELECT id,status,created_at,provider_paid,snapshot->>'total' AS total,COALESCE(snapshot->>'method','PIX') AS method,
     CASE WHEN snapshot->>'method'='DINHEIRO' THEN snapshot->>'checkoutTotal' END AS remittance,
     snapshot->'allocation'->>'carrier' AS service,snapshot->'allocation'->>'name' AS product,
     snapshot->'args'->>'origin' AS origin,snapshot->'allocation'->>'days' AS days,
     snapshot->'recipient'->>'name' AS recipient,snapshot->'args'->>'destination' AS destination,tracking,
     CASE WHEN $2::boolean AND paid_at IS NOT NULL AND payment_id IS NOT NULL THEN snapshot->'allocation'->>'masterShare' END AS commission,
     (paid_at IS NOT NULL AND payment_id IS NOT NULL) AS receipt,
     (status='ISSUED' AND label IS NOT NULL) AS label,
     (status='CART' AND cart_id IS NOT NULL AND payment_id IS NOT NULL AND paid_at IS NOT NULL AND provider_paid IS NOT FALSE) AS can_fetch,
     (status='CART' AND label IS NOT NULL) AS pdf_ready,
     (snapshot->>'invoice' IS NOT NULL) AS invoice,
     (status='ISSUED' AND declaration_url IS NOT NULL AND snapshot->>'invoice' IS NULL) AS declaration,
     CASE WHEN status='WAITING' AND EXISTS(SELECT 1 FROM white_label_carriers WHERE id=$1 AND posting_pix AND operational_enabled) THEN checkout_url END AS url
     FROM wl_postings WHERE ${scoped} AND ($5='' OR lower(tracking)=lower($5) OR lower(id::text)=lower($5) OR left(id::text,8)=lower($5)) ORDER BY created_at DESC,id DESC LIMIT 50 OFFSET $4`,
     [...scope(wl),page*50,scan]);
   return rows.map(r=>{
     if(r.can_fetch&&fetchExistingLabels)r.label=true;
     for(const kind of ["receipt","label","declaration"])r[kind]=r[kind]?"/api/wl/postings/"+r.id+"/"+kind:null;
     return r;
   });
 }
 async function documentFor(wl,id,kind){
   if(!uuid.test(id))fail("Postagem inválida.",400);
   const {rows}=await pool.query(`SELECT id,status,paid_at,payment_id,snapshot,tracking,label,declaration_url,cart_id,provider_paid
     FROM wl_postings WHERE ${scoped} AND id=$4`,[...scope(wl),id]);
   const row=rows[0];
   if(!row?.paid_at||!row.payment_id)fail("Documento indisponível.",404);
   if(kind==="receipt")return require("./white_label_receipt").receipt(row,wl.carrier.brand_name);
   if(kind==="label"&&row.status==="CART"&&row.cart_id&&row.provider_paid!==false&&fetchExistingLabels)
     return fetchExistingLabels(row.cart_id,1);
   const url=kind==="label"?row.label:kind==="declaration"&&!row.snapshot.invoice?row.declaration_url:null;
   if(row.status!=="ISSUED"||!url)fail("Documento indisponível.",404);
   return readLabel(url);
 }
 const reasons={
   FORMAT:"Confira o formato do Wallet ID e o CNPJ.",
   ACCESS:"O Asaas recusou a consulta. Confira a permissão SUB_ACCOUNT:READ.",
   UNAVAILABLE:"A consulta ao Asaas não foi concluída.",
   UNLINKED:"Conta fora da lista de subcontas. O MASTER da transportadora pode validar a titularidade em Recebimentos Asaas.",
   SELF:"A conta recebedora não pode ser a conta pagadora.",
   KEY:"Use uma chave temporária de produção com permissão de leitura dos dados da conta (ACCOUNT_INFO:READ).",
   BLOCKED:"Confira o acesso MASTER e o estado da operação.",
   CHANGED:"Cadastro alterado ou carteira já vinculada a outra empresa. Solicite a conferência da Postal.",
   MISMATCH:"O Asaas não confirmou a correspondência entre o Wallet ID e o CNPJ.",
   INACTIVE:"Conta Asaas com aprovação cadastral pendente.",
   DUPLICATE:"Esta carteira está cadastrada em mais de uma transportadora.",
   VERIFIED:"Titularidade confirmada pelo Asaas."
 };
 async function walletStatus(c){
   const doc=String(c.cnpj||"").replace(/\D/g,"");
   if(!uuid.test(c.asaas_wallet_id)||doc.length!==14)return "FORMAT";
   const duplicates=await pool.query("SELECT 1 FROM white_label_carriers WHERE id<>$1 AND lower(asaas_wallet_id)=lower($2) LIMIT 1",[c.id,c.asaas_wallet_id]);
   if(duplicates.rows.length)return "DUPLICATE";
   try{
     const accounts=await asaas.asaasFetch("/accounts?walletId="+c.asaas_wallet_id,{method:"GET"});
     if(!Array.isArray(accounts.data))return "UNAVAILABLE";
     if(!accounts.data.length)return !accounts.hasMore&&matchedProof(c)?"VERIFIED":"UNLINKED";
     const a=accounts.data[0];
     if(accounts.hasMore||accounts.data.length!==1||a.walletId!==c.asaas_wallet_id||
       String(a.cpfCnpj||"").replace(/\D/g,"")!==doc)return "MISMATCH";
     if(a.deleted||a.disabled||a.blocked||(a.status&&!["ACTIVE","APPROVED"].includes(a.status)))return "INACTIVE";
     return "VERIFIED";
   }catch(e){return [401,403].includes(e.status)?"ACCESS":"UNAVAILABLE";}
 }
 async function validWallet(c){return await walletStatus(c)==="VERIFIED";}
 async function enable(c,actor,initial=false){
   if(!ready()||(initial&&matchedProof(c))||!await validWallet(c))return false;
   const result=await pool.query(`UPDATE white_label_carriers SET posting_pix=true,posting_actor=$2,posting_changed=now()
     WHERE id=$1 AND operational_enabled AND status='DRAFT' AND asaas_wallet_id=$3 AND cnpj=$4
       AND integrated_commission_percent=$5 AND (NOT $6 OR posting_changed IS NULL)
       AND NOT EXISTS(SELECT 1 FROM white_label_carriers WHERE id<>$1 AND lower(asaas_wallet_id)=lower($3))
       RETURNING id`,[c.id,actor,c.asaas_wallet_id,c.cnpj,c.integrated_commission_percent,initial]);
   return !!result.rows.length;
 }
 // Freeze the eligible cohort once. Never re-enable a paused partner on restart.
 async function rollout(){
   if(!pool)return;
   await pool.query("CREATE TABLE IF NOT EXISTS wl_posting_rollout(version INTEGER PRIMARY KEY,started_at TIMESTAMPTZ DEFAULT now())");
   const {rows}=await pool.query(`WITH first_run AS (INSERT INTO wl_posting_rollout(version) VALUES(1)
     ON CONFLICT DO NOTHING RETURNING version)
     SELECT c.* FROM white_label_carriers c,first_run WHERE c.operational_enabled AND c.status='DRAFT'`);
   if(ready()&&!rows.length){
     const pending=await pool.query("SELECT * FROM white_label_carriers WHERE operational_enabled AND NOT posting_pix AND status='DRAFT' LIMIT 20");
     for(const c of pending.rows)console.log("WL_WALLET_CHECK",await walletStatus(c));
   }
   let enabled=0;
   for(const c of rows)if(await enable(c,"POSTAL_INITIAL_VERIFIED",true))enabled++;
   const stats=await pool.query("SELECT count(*) AS total,count(*) FILTER(WHERE operational_enabled) AS operational,count(*) FILTER(WHERE operational_enabled AND coalesce(asaas_wallet_id,'')<>'') AS with_wallet,count(*) FILTER(WHERE posting_pix) AS active FROM white_label_carriers");
   console.log("WL_PIX_ROLLOUT",JSON.stringify({...stats.rows[0],enabled,ready:ready()}));
 }
 function register({app,authenticate,wlMaster,password,requireAuth,requireRole,safeError}){
   const handle=fn=>async(req,res)=>{
     res.setHeader("Cache-Control","private,no-store");
     try{res.json(await fn(req));}catch(e){safeError(res,e,"Falha na postagem. Confira o histórico antes de repetir.");}
   };
   const checks=new Map();
   app.post("/api/wl/verify-wallet",authenticate,wlMaster,password,requireOperational,handle(async req=>{
     const key=req.body?.key;
     if(req.body)delete req.body.key;
     if(!ready()||asaas.isSandbox())fail("Integração de produção indisponível.",503);
     const id=req.wl.carrier.id,now=Date.now();
     if(checks.get(id)>now)fail("Aguarde alguns segundos para consultar novamente.",429);
     checks.set(id,now+15000);
     const result=await verifyExternal(pool,asaas,req.wl,key);
     if(result!=="VERIFIED")fail(reasons[result]||reasons.UNAVAILABLE);
     return {verified:true,message:"Titularidade validada. Revogue a chave temporária no Asaas. A liberação depende do MASTER Postal."};
   }));
   for(const kind of ["receipt","label","declaration"]){
     app.get("/api/wl/postings/:id/"+kind,authenticate,password,async(req,res)=>{
       res.setHeader("Cache-Control","private,no-store");
       try{
         const bytes=await documentFor(req.wl,req.params.id,kind);
         res.setHeader("Content-Disposition",'inline; filename="'+kind+'-'+req.params.id+'.pdf"');
         res.type("application/pdf").send(bytes);
       }catch(error){safeError(res,error,"Não foi possível consultar o documento. Tente novamente sem refazer a postagem.");}
     });
   }
   app.get("/api/wl/postings",authenticate,password,handle(req=>{
     const page=Number(req.query.page||0);
     if(!Number.isInteger(page)||page<0||page>1000000)fail("Página inválida.",400);
     return list(req.wl,page,String(req.query.scan||"").trim().slice(0,100));
   }));
   app.post("/api/wl/postings",authenticate,password,requireOperational,handle(req=>checkout(req.wl,req.body)));
   app.get("/api/admin/white-label-carriers/:id/wallet-check",requireAuth,requireRole("ADMIN"),handle(async req=>{
     if(!uuid.test(req.params.id))fail("Empresa inválida.",400);
     const c=(await pool.query("SELECT * FROM white_label_carriers WHERE id=$1",[req.params.id])).rows[0];
     if(!c)fail("Empresa não encontrada.",404);
     if(!ready())fail("Integrações de produção indisponíveis.");
     const status=await walletStatus(c);
     return {status,message:reasons[status]};
   }));
   app.patch("/api/admin/white-label-carriers/:id/posting-pix",requireAuth,requireRole("ADMIN"),handle(async req=>{
     const {enabled,wallet,percent}=req.body;
     if(typeof enabled!=="boolean"||!uuid.test(req.params.id))fail("Parâmetros inválidos.",400);
     if(enabled&&(!ready()||!uuid.test(wallet)||!Number.isFinite(percent)))fail("Confira a carteira, a comissão e as integrações de produção.");
     if(enabled){
       const c=(await pool.query("SELECT * FROM white_label_carriers WHERE id=$1",[req.params.id])).rows[0];
       if(!c||c.asaas_wallet_id!==wallet||Number(c.integrated_commission_percent)!==percent||!await enable(c,req.user.userId))
         fail("Verifique a operação, comissão e titularidade da conta Asaas pelo CNPJ.");
     }else{
       await pool.query("UPDATE white_label_carriers SET posting_pix=false,posting_changed=now(),posting_actor=$2 WHERE id=$1",[req.params.id,req.user.userId]);
     }
     return {enabled};
   }));
   app.get("/api/admin/wl-postings",requireAuth,requireRole("ADMIN"),handle(async()=>(
     await pool.query(`SELECT p.id,c.brand_name,p.status,p.checkout_id,p.cart_id,p.updated_at,p.snapshot->>'total' AS total,COALESCE(p.snapshot->>'method','PIX') AS method,
     p.snapshot->'allocation' AS allocation FROM wl_postings p JOIN white_label_carriers c ON c.id=p.carrier_id
     ORDER BY p.updated_at DESC LIMIT 100`)).rows));
 }
 return {offer,checkout,event,worker,list,documentFor,register,rollout,walletStatus,ready};
}
module.exports={init,create,verified,packageItem};
