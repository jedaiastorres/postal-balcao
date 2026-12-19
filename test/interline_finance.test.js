"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {preview,rehearse}=require("../interline_finance");
const order={id:"demo",status:"READY",payment_status:"NOT_CHARGED",seller_key:"A",
 gross_cents:"10000",postal_commission_cents:"1000",seller_margin_cents:"3000",
 entries:[["A","SELLER_MARGIN",3000],["POSTAL","POSTAL_FEE",1000],
 ["B","DELIVERY",4000],["POSTAL","COLLECTION",2000]].map(([key,purpose,amount])=>
 ({key,purpose,amount,state:"NOT_FUNDED",enabled:true,name:key,wallet:"wallet-"+key}))};
const plan=preview(order,199);
const received={id:"1",orderId:"demo",type:"PAYMENT_RECEIVED",amountCents:10199,netCents:10000};
const refund={orderId:"demo",id:"2",type:"PAYMENT_PARTIALLY_REFUNDED",amountCents:1500};
test("consolida comissão e coleta da Postal sem descontar duas vezes",()=>{
 assert.equal(plan.beneficiaries.find(x=>x.name==="POSTAL").amountCents,3000);
 assert.equal(plan.sellerNetCents,3000);
 assert.equal(plan.transfersCents+plan.postalRetainedCents+plan.feeCents,10199);
 assert.equal(plan.charging,false);
 assert.equal(plan.settlementsEnabled,false);
 assert.deepEqual(plan.warnings,[]);
});
test("divergência, cancelamento, pagamento anterior e tarifa excessiva",()=>{
 for(const patch of [{gross_cents:9999},{postal_commission_cents:900},{status:"CANCELED"},
  {status:"PENDING_ACCEPTANCE"},{payment_status:"RECEIVED"},{entries:[]}])
  assert.throws(()=>preview({...order,...patch},199));
 for(const badFee of [NaN,-1,0.1])assert.throws(()=>preview(order,badFee));
 assert.throws(()=>preview(order,1000000000),/inválido/);
});
test("confirmação não liquida, duplicidade não credita e estornos fecham centavos",()=>{
 const events=[{id:"0",orderId:"demo",type:"PAYMENT_CONFIRMED"},received,received,refund,refund,
  {id:"3",orderId:"demo",type:"PAYMENT_REFUNDED",amountCents:8699}];
 const result=rehearse(plan,events);
 assert.deepEqual(result.map(x=>x.state),["CONFIRMED","RECEIVED","RECEIVED","PARTIAL","PARTIAL","REFUNDED"]);
 assert.equal(result[2].duplicate,true);
 assert.equal(result[4].refunded,1500);
 assert.equal(result.at(-1).refunded,10199);
 assert.equal(order.payment_status,"NOT_CHARGED");
});
test("bloqueia eventos divergentes, fora de ordem e de outro pedido",()=>{
 for(const events of [[refund],[{...received,orderId:"other"}],[{...received,netCents:9800}],
   [received,{...received,amountCents:9000}],[received,{...refund,amountCents:10200}],
   [received,{...refund,type:"PAYMENT_REFUNDED"}]])
   assert.throws(()=>rehearse(plan,events));
 assert.equal(rehearse(plan,[received,{...refund,type:"PAYMENT_CHARGEBACK_REQUESTED"}]).at(-1).state,"DISPUTED");
});
const {splitDraft}=require("../interline_finance");
test("Postal emite e retém comissão e coleta, vendedor recebe a margem líquida",()=>{
 assert.equal(plan.checkoutAccountOwner,"POSTAL");
 assert.equal(plan.postalRetainedCents,3000);
 assert.equal(plan.transfersCents,7000);
 assert.deepEqual(splitDraft(order,199,"wallet-postal").splits,[
  {walletId:"wallet-a",fixedValue:30},{walletId:"wallet-b",fixedValue:40}]);
 assert.throws(()=>splitDraft(order,199," WALLET-A "),/emissora/);
 assert.throws(()=>splitDraft(order,199,""),/emissora/);
 assert.throws(()=>splitDraft({...order,entries:order.entries.map(x=>({...x,wallet:""}))},199,"postal"),/pendente/);
});
test("vendedor executa a coleta e recebe um único split, sem comissão em dobro",()=>{
 const other={...order,entries:order.entries.map(x=>x.purpose==="COLLECTION"?{...x,key:"A",wallet:"wallet-A"}:x)};
 assert.equal(preview(other,199).postalRetainedCents,1000);
 assert.deepEqual(splitDraft(other,199,"postal").splits,[{walletId:"wallet-a",fixedValue:50},{walletId:"wallet-b",fixedValue:40}]);
});
test("quando Postal vende, sua margem e etapa permanecem na conta central",()=>{
 const own={...order,seller_key:"POSTAL",postal_commission_cents:0,seller_margin_cents:4000,
 entries:order.entries.map(x=>x.purpose==="SELLER_MARGIN"?{...x,key:"POSTAL",amount:4000}:x.purpose==="POSTAL_FEE"?{...x,amount:0}:x)};
 assert.equal(preview(own,199).postalRetainedCents,6000);
 assert.deepEqual(splitDraft(own,199,"postal").splits,[{walletId:"wallet-b",fixedValue:40}]);
});
test("cliente paga a tarifa PIX só uma vez e todas as parcelas permanecem intactas",()=>{
 const base=preview(order,0);
 for(const fee of [0,1,199,3001]){
   const view=preview(order,fee);
   assert.equal(view.feePayer,"CUSTOMER");
   assert.equal(view.customerTotalCents,10000+fee);
   assert.equal(view.grossCents,10000);
   assert.equal(view.netCents,10000);
   assert.deepEqual(view.beneficiaries,base.beneficiaries);
   assert.deepEqual(splitDraft(order,fee,"postal").splits,splitDraft(order,0,"postal").splits);
   assert.deepEqual(preview(order,fee),view);
 }
 for(const amountCents of [10000,10398])
   assert.throws(()=>rehearse(plan,[{...received,amountCents}]),/divergente/);
});
