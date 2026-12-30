"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {settleWalletCart}=require("../provider_wallet_payment");
const original={accountScope:"postal",cartId:"42",orderId:"pedido-1",source:"BALCAO",
  packageIds:["8","9"],expectedTotalCents:1234,customerPaymentConfirmed:true,isSimulation:false};
function fixture(overrides={}){
  let row=null,pays=0,reads=0,state="UNPAID",lastRequest;
  const repository={
    async get(){return row;},
    async claim(p){
      if(row)return false;
      row={source:p.source,order_id:p.orderId,package_ids:p.packageIds,expected_total_cents:p.expectedTotalCents,status:"CLAIMED"};
      return true;
    },
    async finish(p,status){if(row.status!=="CONFIRMED")row.status=status;}
  };
  const provider={supportsAtomicSettlement:true,async inspect(){
    reads++;
    return {cartId:"42",packageIds:["8","9"],paymentState:state,totalCents:1234,balanceCents:2000,...overrides.cart};
  },async payExistingCart(req){pays++;lastRequest=req;state="PAID";if(overrides.timeout)throw Error("timeout");}};
  Object.assign(provider,overrides.provider);
  const deps={enabled:true,repository,provider};
  return {run:(p=original,d=deps)=>settleWalletCart(p,d),counts:()=>[pays,reads],
    setState:s=>{state=s;},attempt:()=>row,request:()=>lastRequest,deps};
}
test("pagamento único com confirmação e total exato",async()=>{
  const f=fixture();
  assert.equal((await f.run()).status,"CONFIRMED");
  assert.deepEqual(f.request().packageIds,["8","9"]);
  assert.equal(f.request().expectedTotalCents,1234);
  assert.equal(f.attempt().status,"CONFIRMED");
  assert.equal((await f.run()).status,"CONFIRMED");
  assert.equal(f.counts()[0],1);
});
test("simulador, pagamento não confirmado e recurso desligado nunca acessam provedor",async()=>{
  const f=fixture();
  for(const p of [{...original,isSimulation:true},{...original,customerPaymentConfirmed:false}]){
    assert.equal((await f.run(p)).status,"INELIGIBLE");
  }
  assert.equal((await f.run(original,{...f.deps,enabled:false})).status,"DISABLED");
  assert.deepEqual(f.counts(),[0,0]);
});
test("adaptador não homologado nunca acessa provedor",async()=>{
  const f=fixture({provider:{supportsAtomicSettlement:false}});
  assert.equal((await f.run()).status,"ADAPTER_UNVERIFIED");
  assert.deepEqual(f.counts(),[0,0]);
});
test("pagamento concorrente: somente uma chamada",async()=>{
  const f=fixture();
  const results=await Promise.all([f.run(),f.run(),f.run()]);
  assert(results.some(r=>r.status==="CONFIRMED"));
  assert.equal(f.counts()[0],1);
});
test("mesmo carrinho associado a outro pedido ou tenant: bloqueia",async()=>{
  const f=fixture();
  await f.run();
  assert.equal((await f.run({...original,source:"WHITE_LABEL",orderId:"pedido-2"})).status,"REVIEW");
  assert.equal(f.counts()[0],1);
});
test("saldo insuficiente, preço alterado, pacotes divergentes e estado desconhecido não cobram",async()=>{
  for(const [cart,status] of [
    [{balanceCents:1233},"AWAITING_FUNDS"],[{totalCents:1235},"REVIEW"],[{cartId:"43"},"REVIEW"],
    [{packageIds:["99","9"]},"REVIEW"],[{paymentState:"UNKNOWN"},"REVIEW"]
  ]){
    const f=fixture({cart});
    assert.equal((await f.run()).status,status);
    assert.equal(f.counts()[0],0);
    assert.equal(f.attempt(),null);
  }
});
test("carrinho já pago não debita",async()=>{
  const f=fixture();f.setState("PAID");
  assert.equal((await f.run()).status,"CONFIRMED");
  assert.equal(f.counts()[0],0);
});
test("timeout após débito resolve por leitura e não por nova cobrança",async()=>{
  const f=fixture({timeout:true});
  assert.equal((await f.run()).status,"CONFIRMED");
  assert.equal((await f.run()).status,"CONFIRMED");
  assert.equal(f.counts()[0],1);
});
test("erro de pagamento sem confirmação mantém claim e permite apenas reconciliação",async()=>{
  let calls=0;
  const f=fixture({provider:{async payExistingCart(){calls++;throw Error("503");}}});
  assert.equal((await f.run()).status,"RECONCILIATION_PENDING");
  assert.equal(f.attempt().status,"UNCERTAIN");
  assert.equal((await f.run()).status,"RECONCILIATION_PENDING");
  assert.equal(calls,1);
  f.setState("PAID");
  assert.equal((await f.run()).status,"CONFIRMED");
  assert.equal(calls,1);
});
test("reinício após claim sem confirmação bloqueia nova cobrança",async()=>{
  const f=fixture();
  await f.deps.repository.claim(original,"x");
  assert.equal((await f.run()).status,"RECONCILIATION_PENDING");
  assert.equal(f.counts()[0],0);
});
test("adaptador híbrido sem orçamento deixa carrinho pendente, sem claim ou débito",async()=>{
  const f=fixture({provider:{supportsAtomicSettlement:false,supportsGuardedBrowser:true,async preflight(){throw Error("BROWSER_BUDGET_EXHAUSTED");}}});
  assert.equal((await f.run(original,{...f.deps,allowGuardedBrowser:true})).status,"BUDGET_EXHAUSTED");
  assert.equal(f.attempt(),null);
  assert.equal(f.counts()[0],0);
});
test("adaptador híbrido usa pré-validação e não retorna ao navegador após tentativa incerta",async()=>{
  let preflights=0,calls=0;
  const f=fixture({provider:{supportsAtomicSettlement:false,supportsGuardedBrowser:true,async preflight(){preflights++;return this.inspect();},async payExistingCart(){calls++;throw Error("timeout");}}});
  const deps={...f.deps,allowGuardedBrowser:true};
  assert.equal((await f.run(original,deps)).status,"RECONCILIATION_PENDING");
  assert.equal(preflights,2);assert.equal(calls,1);
  assert.equal((await f.run(original,deps)).status,"RECONCILIATION_PENDING");
  assert.equal(preflights,2);assert.equal(calls,1);
});
