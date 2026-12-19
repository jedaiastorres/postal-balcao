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
const received={id:"1",orderId:"demo",type:"PAYMENT_RECEIVED",amountCents:10000,netCents:9801};
const refund={orderId:"demo",id:"2",type:"PAYMENT_PARTIALLY_REFUNDED",amountCents:1500};
test("consolida comissão e coleta da Postal sem descontar duas vezes",()=>{
 assert.equal(plan.beneficiaries.find(x=>x.name==="POSTAL").amountCents,3000);
 assert.equal(plan.sellerNetCents,2801);
 assert.equal(plan.transfersCents+plan.sellerNetCents+plan.feeCents,10000);
 assert.equal(plan.charging,false);
 assert.equal(plan.settlementsEnabled,false);
 assert.deepEqual(plan.warnings,[]);
});
test("divergência, cancelamento, pagamento anterior e tarifa excessiva",()=>{
 for(const patch of [{gross_cents:9999},{postal_commission_cents:900},{status:"CANCELED"},
  {status:"PENDING_ACCEPTANCE"},{payment_status:"RECEIVED"},{entries:[]}])
  assert.throws(()=>preview({...order,...patch},199));
 for(const badFee of [NaN,-1,0.1])assert.throws(()=>preview(order,badFee));
 const deficit=preview(order,3001);
 assert.equal(deficit.warnings.length,2);
 assert.throws(()=>rehearse(deficit,[received]));
});
test("confirmação não liquida, duplicidade não credita e estornos fecham centavos",()=>{
 const events=[{id:"0",orderId:"demo",type:"PAYMENT_CONFIRMED"},received,received,refund,refund,
  {id:"3",orderId:"demo",type:"PAYMENT_REFUNDED",amountCents:8500}];
 const result=rehearse(plan,events);
 assert.deepEqual(result.map(x=>x.state),["CONFIRMED","RECEIVED","RECEIVED","PARTIAL","PARTIAL","REFUNDED"]);
 assert.equal(result[2].duplicate,true);
 assert.equal(result[4].refunded,1500);
 assert.equal(result.at(-1).refunded,10000);
 assert.equal(order.payment_status,"NOT_CHARGED");
});
test("bloqueia eventos divergentes, fora de ordem e de outro pedido",()=>{
 for(const events of [[refund],[{...received,orderId:"other"}],[{...received,netCents:9800}],
   [received,{...received,amountCents:9000}],[received,{...refund,amountCents:10001}],
   [received,{...refund,type:"PAYMENT_REFUNDED"}]])
   assert.throws(()=>rehearse(plan,events));
 assert.equal(rehearse(plan,[received,{...refund,type:"PAYMENT_CHARGEBACK_REQUESTED"}]).at(-1).state,"DISPUTED");
});
