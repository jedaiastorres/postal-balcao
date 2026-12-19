"use strict";
// Read-only rehearsal. This module never calls a provider or changes order state.
const {requiredUuid,verifySplitPlan}=require("./interline_network");
const conflict=message=>Object.assign(new Error(message),{status:409});
function cents(value){
 if(typeof value!=="number"||!Number.isSafeInteger(value)||value<0||value>1_000_000_000)
   throw conflict("Valor financeiro inválido.");
 return value;
}
function preview(order,feeCents){
 const fee=cents(feeCents),gross=cents(Number(order.gross_cents));
 const entries=order.entries;
 const amounts=new Map(),purposes=new Set(),wallets=new Set(),warnings=[];
 if(order.status!=="READY"||order.payment_status!=="NOT_CHARGED")
   throw conflict("A prévia exige etapas aceitas e pedido sem cobrança.");
 let total=0;
 for(const entry of entries){
   const amount=cents(entry.amount);
   if(purposes.has(entry.purpose)||entry.state!=="NOT_FUNDED")
     throw conflict("Etapas duplicadas ou com movimentação financeira.");
   purposes.add(entry.purpose);
   if(entry.purpose==="POSTAL_FEE"&&(entry.key!=="POSTAL"||amount!==Number(order.postal_commission_cents))||
      entry.purpose==="SELLER_MARGIN"&&(entry.key!==order.seller_key||amount!==Number(order.seller_margin_cents)))
     throw conflict("Contrato e rateio divergentes.");
   total+=amount;
   if(!amount)continue;
   if(!amounts.has(entry.key)){
     const issuer=entry.key==="POSTAL",seller=entry.key===order.seller_key;
     amounts.set(entry.key,{name:entry.name,issuer,seller,amountCents:0});
     if(entry.key!=="POSTAL"&&!entry.enabled)warnings.push("Participante com operação pausada.");
     const wallet=String(entry.wallet||"").trim().toLowerCase();
     if(!issuer&&!wallet)warnings.push("Carteira de participante pendente.");
     else if(!issuer&&wallets.has(wallet))warnings.push("Carteira repetida entre empresas. Revise os titulares.");
     else wallets.add(wallet);
   }
   amounts.get(entry.key).amountCents+=amount;
 }
 if(total!==gross||!["SELLER_MARGIN","POSTAL_FEE","COLLECTION","DELIVERY"].every(k=>purposes.has(k)))
   throw conflict("Rateio incompleto ou divergente do preço contratado.");
 // Postal issues the checkout. Add the PIX fee once, outside the frozen freight allocations.
 const seller=amounts.get(order.seller_key);
 if(!seller)throw conflict("Vendedor sem parcela no rateio.");
 const customerTotalCents=cents(gross+fee);
 const beneficiaries=[...amounts.values()];
 const transfers=beneficiaries.filter(x=>!x.issuer).reduce((sum,x)=>sum+x.amountCents,0);
 const net=customerTotalCents-fee;
 const retained=amounts.get("POSTAL")?.amountCents||0;
 if(net<transfers||net-transfers!==retained)throw conflict("Rateio divergente do líquido disponível.");
 return {simulation:true,charging:false,settlementsEnabled:false,orderId:order.id,
   checkoutAccountOwner:"POSTAL",postalRetainedCents:retained,
   grossCents:gross,customerTotalCents,feePayer:"CUSTOMER",feeCents:fee,netCents:net,transfersCents:transfers,
   sellerNetCents:seller.amountCents,marginAfterFeeCents:Number(order.seller_margin_cents),
   postalCommissionCents:Number(order.postal_commission_cents),beneficiaries,warnings:[...new Set(warnings)]};
}
// Internal only. Do not expose wallet IDs in the preview or send this draft to Asaas.
function splitDraft(order,fee,issuerWalletId){
 const plan=preview(order,fee);
 if(plan.warnings.length)throw conflict(plan.warnings.join(" "));
 const issuer=String(issuerWalletId||"").trim().toLowerCase();
 const grouped=new Map();
 for(const e of order.entries){
   if(e.key==="POSTAL"||!e.amount)continue;
   const walletId=String(e.wallet||"").trim().toLowerCase();
   const amount=e.amount;
   const item=grouped.get(e.key)||{walletId,fixedCents:0};
   if(item.walletId!==walletId)throw conflict("Carteiras divergentes para a mesma empresa.");
   item.fixedCents+=amount;
   grouped.set(e.key,item);
 }
 const splits=[...grouped.values()].filter(x=>x.fixedCents>0);
 const checked=verifySplitPlan({issuerWalletId:issuer,splits,netAvailableCents:plan.netCents});
 if(checked.issuerRemainderCents!==plan.postalRetainedCents)throw conflict("Saldo Postal divergente.");
 return {simulation:true,charging:false,customerTotalCents:plan.customerTotalCents,splits:splits.map(x=>({walletId:x.walletId,fixedValue:x.fixedCents/100}))};
}
async function forOrder(pool,key,id,fee){
 const {rows}=await pool.query(`SELECT o.id,o.seller_key,o.status,o.payment_status,o.gross_cents,
 o.postal_commission_cents,o.seller_margin_cents,
 (SELECT jsonb_agg(jsonb_build_object('key',a.operator_key,'purpose',a.purpose,
 'amount',a.amount_cents,'state',a.settlement_state,'name',m.display_name,
 'wallet',c.asaas_wallet_id,'enabled',c.operational_enabled) ORDER BY a.operator_key,a.purpose)
 FROM interline_allocations a JOIN interline_members m ON m.operator_key=a.operator_key
 LEFT JOIN white_label_carriers c ON c.id=m.carrier_id WHERE a.order_id=o.id) AS entries
 FROM interline_orders o WHERE o.id=$1 AND (o.seller_key=$2 OR $2='POSTAL')`,
 [requiredUuid(id,"Pedido"),key]);
 if(!rows[0])throw Object.assign(new Error("Pedido não encontrado."),{status:404});
 return preview({...rows[0],entries:rows[0].entries||[]},fee);
}
// Exercise payment transitions on an isolated synthetic record, never on interline_orders.
function rehearse(plan,events){
 if(plan.simulation!==true||plan.charging!==false||plan.netCents<plan.transfersCents)
   throw conflict("Prévia inválida para simulação.");
 let state="PENDING",refunded=0;
 const seen=new Map();
 return events.map(event=>{
   const signature=JSON.stringify([event.type,event.amountCents,event.netCents]);
   if(!event.id||event.orderId!==plan.orderId)throw conflict("Evento sem vínculo com o pedido.");
   if(seen.has(event.id)){
     if(seen.get(event.id)!==signature)throw conflict("Evento duplicado com valores divergentes.");
     return {state,refunded,duplicate:true};
   }
   seen.set(event.id,signature);
   if(event.type==="PAYMENT_CONFIRMED"&&state==="PENDING")state="CONFIRMED";
   else if(event.type==="PAYMENT_RECEIVED"&&["PENDING","CONFIRMED"].includes(state)){
     if(event.amountCents!==plan.customerTotalCents||event.netCents!==plan.netCents)throw conflict("Valor recebido divergente.");
     state="RECEIVED";
   }else if(["PAYMENT_REFUNDED","PAYMENT_PARTIALLY_REFUNDED"].includes(event.type)&&["RECEIVED","PARTIAL"].includes(state)){
     refunded+=cents(event.amountCents);
     if(!event.amountCents||refunded>plan.customerTotalCents||(event.type==="PAYMENT_REFUNDED")!==(refunded===plan.customerTotalCents))
       throw conflict("Estorno divergente.");
     state=refunded===plan.customerTotalCents?"REFUNDED":"PARTIAL";
   }else if(event.type==="PAYMENT_CHARGEBACK_REQUESTED"&&["RECEIVED","PARTIAL"].includes(state))state="DISPUTED";
   else throw conflict("Evento fora de sequência.");
   return {state,refunded,duplicate:false};
 });
}
module.exports={splitDraft,preview,forOrder,rehearse};
