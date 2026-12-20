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
