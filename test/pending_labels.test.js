const test=require('node:test');
const assert=require('node:assert/strict');
const {PDFDocument}=require('pdf-lib');
const {collectLabels,eligible,available}=require('../pending_labels');
async function pdf(){const d=await PDFDocument.create();d.addPage([284,425]);return Buffer.from(await d.save());}
test("imprime apenas PDF válido do envio, mesmo sem rastreio",async()=>{
 const s={cartId:7,volumes:[{labelA4Url:"a",labelA6Url:"b"}]};
 const bytes=await collectLabels(s,1,async url=>url==="b"?Buffer.from("erro"):pdf());
 assert.equal((await PDFDocument.load(bytes)).getPageCount(),1);
 assert.equal(s.volumes[0].printUrl,"a");
 const o={status:"PROVIDER_PAYMENT_PENDING",payment_status:"PAID",conect_cart_id:7,provider_payment_status:"PAID_AWAITING_LABEL",shipment_volumes:s.volumes};
 assert.ok(available(o));
 for(const diff of [{payment_status:"PENDING"},{is_simulation:true},{conect_cart_id:null},{provider_payment_status:"AWAITING_FUNDS"},{status:"CANCELED"}])assert.ok(!eligible({...o,...diff}));
});
test("não imprime PDF parcial, repetido, indisponível ou não pago",async()=>{
 const s={cartId:7,volumes:[{labelA4Url:"a"},{labelA4Url:"a"}]};
 assert.equal(await collectLabels(s,1,pdf),null);
 assert.equal(await collectLabels(s,2,pdf),null);
 s.volumes[1].labelA4Url="b";
 assert.equal(await collectLabels(s,2,async()=>Buffer.from("503")),null);
 assert.equal(await collectLabels({...s,providerPaid:false},2,()=>assert.fail()),null);
 const result=await collectLabels(s,2,pdf);
 assert.equal((await PDFDocument.load(result)).getPageCount(),2);
});

const {createPaymentRequiredBackoff}=require('../pending_labels');
test("HTTP 402 interrompe tentativas automáticas no carrinho sem mudar confirmação financeira",async()=>{
 let now=0,reads=0;
 const backoff=createPaymentRequiredBackoff({now:()=>now,delayMs:300000});
 const s={cartId:190311,providerPaid:null,volumes:[{labelA4Url:"A",labelA6Url:"B"}]};
 const paymentRequired=async()=>{reads++;throw Object.assign(Error("payment required"),{httpStatus:402});};
 assert.equal(await collectLabels(s,1,paymentRequired,{backoff}),null);
 assert.equal(reads,1);
 assert.equal(s.providerPaid,null);
 assert.equal(await collectLabels(s,1,paymentRequired,{backoff}),null);
 assert.equal(reads,1);
 // Manual request is never throttled. No fake paid/issued state persists.
 assert.ok(await collectLabels(s,1,pdf));
 now=300000;
 assert.equal(await collectLabels(s,1,paymentRequired,{backoff}),null);
 assert.equal(reads,2);
});
test("novo status pago libera consulta de imediato e a espera é isolada por carrinho",async()=>{
 const backoff=createPaymentRequiredBackoff();
 const s={cartId:190311,providerPaid:null,volumes:[{labelA4Url:"A"}]};
 const paymentRequired=async()=>{throw Object.assign(Error("payment required"),{httpStatus:402});};
 await collectLabels(s,1,paymentRequired,{backoff});
 assert.ok(await collectLabels({...s,cartId:190312},1,pdf,{backoff}));
 assert.ok(await collectLabels({...s,providerPaid:true},1,pdf,{backoff}));
 assert.equal(s.providerPaid,null);
});
test("erro transitório não bloqueia outra versão da etiqueta nem outro ciclo",async()=>{
 const backoff=createPaymentRequiredBackoff();
 const s={cartId:190311,providerPaid:true,volumes:[{labelA4Url:"A",labelA6Url:"B"}]};
 const read=async url=>{if(url==="B")throw Object.assign(Error("unavailable"),{httpStatus:503});return pdf();};
 assert.ok(await collectLabels(s,1,read,{backoff}));
 assert.ok(await collectLabels(s,1,read,{backoff}));
});
