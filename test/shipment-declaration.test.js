const test=require("node:test");
const assert=require("node:assert/strict");
const {validateDeclaration,canAttachInvoice,providerErrorSummary}=require("../shipment_corrections");
const quote={postalCompanyId:5,package:{declaredValue:1986.75,volumes:[{declaredValue:1986.75}]}};
const item={description:"Material de escritório",quantity:1,value:1986.75};
const paid={status:"PROVIDER_PAYMENT_PENDING",provider_payment_status:"REJECTED_INPUT",payment_status:"PAID",package_data:quote.package};
test("soma correta não comprova limite de valor",()=>validateDeclaration(quote,[item],""));
for(const patch of [{description:"ab"},{description:"x".repeat(51)},{quantity:0.5},{quantity:1001},{value:1.234},{value:1986.74},{value:"erro"}])
  test("rejeitar antes de pagar "+JSON.stringify(patch),()=>assert.throws(()=>validateDeclaration(quote,[{...item,...patch}],""),{status:422}));
test("somente recusa explícita sem vínculo permite anexar nota",()=>{
  assert.equal(canAttachInvoice(paid),true);
  for(const patch of [{provider_payment_status:"PROCESSING"},{provider_payment_status:"ERROR"},{payment_status:"PENDING"},{invoice_number:"123"},{shipment_volumes:[{}]},{conect_cart_id:1},{provider_payment_ref:"1"},{tracking_code:"abc"},{is_simulation:true},{package_count:2}])
    assert.equal(canAttachInvoice({...paid,...patch}),false);
});
test("motivos de recusa permanecem específicos e sem dados pessoais",()=>{
  for(const [field,pattern] of [["declaration.0.description",/descrição/],["declaration.0.quantity",/quantidade/],["declaração valor máximo",/limite/],["declaration",/Confira os itens/]]){
    const summary=providerErrorSummary(field+" pessoa privada");
    assert.match(summary,pattern);
    assert.equal(providerErrorSummary(summary),summary);
    assert.doesNotMatch(summary,/pessoa privada/);
  }
});
const {pendingLabelMessage}=require("../shipment_corrections");
test("pagamento do cliente não comprova o da postagem",()=>{
  assert.match(pendingLabelMessage({providerPaid:null}),/não confirmou/);
  assert.match(pendingLabelMessage({providerPaid:false}),/Não cobre/);
  assert.match(pendingLabelMessage({providerPaid:true}),/confirmado/);
});
