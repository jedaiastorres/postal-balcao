"use strict";

// Preparação isolada, sem chamadas reais. O adaptador oficial da ConectEnvios
// deve ser homologado antes de ligar este fluxo aos workers.
const {createHash}=require("node:crypto");
const safeId=v=>typeof v==="string"&&/^[a-zA-Z0-9_-]{1,100}$/.test(v);
const money=v=>Number.isSafeInteger(v)&&v>0;
const samePackages=(a,b)=>{
  if(!Array.isArray(a)||!Array.isArray(b)||!a.length||a.length!==b.length||!a.every(safeId)||!b.every(safeId))return false;
  const setA=new Set(a),setB=new Set(b);
  return setA.size===a.length&&setB.size===b.length&&a.every(x=>setB.has(x));
};
const valid=({accountScope,cartId,orderId,source,packageIds,expectedTotalCents,customerPaymentConfirmed,isSimulation})=>
  safeId(accountScope)&&safeId(cartId)&&safeId(orderId)&&["BALCAO","WHITE_LABEL"].includes(source)&&
  samePackages(packageIds,packageIds)&&money(expectedTotalCents)&&customerPaymentConfirmed===true&&isSimulation===false;
const keyOf=p=>"postal-"+createHash("sha256").update(JSON.stringify([p.accountScope,p.cartId])).digest("hex").slice(0,48);
const matches=(attempt,p)=>attempt?.source===p.source&&attempt?.order_id===p.orderId&&
  Number(attempt.expected_total_cents)===p.expectedTotalCents&&samePackages(attempt.package_ids,p.packageIds);
const identity=(cart,p)=>cart&&cart.cartId===p.cartId&&samePackages(cart.packageIds,p.packageIds);
const canCharge=(cart,p)=>identity(cart,p)&&cart.paymentState==="UNPAID"&&cart.totalCents===p.expectedTotalCents&&
  Number.isSafeInteger(cart.balanceCents)&&cart.balanceCents>=p.expectedTotalCents;
const outcome=(status)=>({status});

// O adaptador deve garantir pagamento atômico do carrinho existente,
// proteção contra alteração do preço/duplo débito e reconciliação por referência.
// Em caso de resultado incerto, NUNCA repetimos a chamada de pagamento.
async function settleWalletCart(p,{enabled=false,repository,provider,allowGuardedBrowser=false}={}){
  if(!enabled)return outcome("DISABLED");
  if(!valid(p))return outcome("INELIGIBLE");
  const guarded=allowGuardedBrowser===true&&provider?.supportsGuardedBrowser===true&&typeof provider.preflight==="function";
  if(!repository||(!guarded&&provider?.supportsAtomicSettlement!==true)||
     typeof provider.inspect!=="function"||typeof provider.payExistingCart!=="function")
    return outcome("ADAPTER_UNVERIFIED");
  const attempt=await repository.get(p);
  if(attempt&&!matches(attempt,p))return outcome("REVIEW");
  let cart;
  try{cart=guarded&&!attempt?await provider.preflight(p):await provider.inspect(p.cartId);}catch(e){return outcome(guarded&&e?.message==="BROWSER_BUDGET_EXHAUSTED"?"BUDGET_EXHAUSTED":"INSPECTION_PENDING");}
  if(!identity(cart,p))return outcome("REVIEW");
  if(cart.paymentState==="PAID"){
    // Não cobrar novamente. A conciliação precisa comprovar o valor pago.
    if(cart.totalCents!==p.expectedTotalCents)return outcome("REVIEW");
    if(attempt)await repository.finish(p,"CONFIRMED");
    return outcome("CONFIRMED");
  }
  if(attempt)return outcome("RECONCILIATION_PENDING");
  if(cart.paymentState!=="UNPAID"||cart.totalCents!==p.expectedTotalCents)return outcome("REVIEW");
  if(!Number.isSafeInteger(cart.balanceCents))return outcome("REVIEW");
  if(!canCharge(cart,p))return outcome("AWAITING_FUNDS");
  // O armazenamento compartilhado entre Balcão e White Label permite
  // somente um vencedor, mesmo com vários workers, eventos ou réplicas.
  if(!await repository.claim(p,keyOf(p)))return outcome("RECONCILIATION_PENDING");
  try{
    // Nova leitura antes de qualquer débito; o provedor também deve revalidar
    // atomicamente os dados esperados no exato momento do pagamento.
    cart=guarded?await provider.preflight(p):await provider.inspect(p.cartId);
    if(identity(cart,p)&&cart.paymentState==="PAID"&&cart.totalCents===p.expectedTotalCents){
      await repository.finish(p,"CONFIRMED");
      return outcome("CONFIRMED");
    }
    if(!canCharge(cart,p)){
      await repository.finish(p,"REVIEW");
      return outcome("REVIEW");
    }
    await provider.payExistingCart({cartId:p.cartId,packageIds:[...p.packageIds],
      expectedTotalCents:p.expectedTotalCents,idempotencyKey:keyOf(p)});
  }catch{
    // Um timeout/503 ou falha de conexão não prova que não houve débito.
    // A consulta posterior, nunca outro POST, é o próximo passo.
  }
  try{
    cart=await provider.inspect(p.cartId);
    if(identity(cart,p)&&cart.paymentState==="PAID"&&cart.totalCents===p.expectedTotalCents){
      await repository.finish(p,"CONFIRMED");
      return outcome("CONFIRMED");
    }
  }catch{}
  await repository.finish(p,"UNCERTAIN");
  return outcome("RECONCILIATION_PENDING");
}

const schema=`CREATE TABLE IF NOT EXISTS conectenvios_cart_payment_attempts (
  account_scope TEXT NOT NULL,
  cart_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('BALCAO','WHITE_LABEL')),
  order_id TEXT NOT NULL,
  package_ids JSONB NOT NULL,
  expected_total_cents BIGINT NOT NULL CHECK (expected_total_cents>0),
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('CLAIMED','UNCERTAIN','CONFIRMED','REVIEW')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(account_scope,cart_id)
)`;
function createWalletPaymentRepository(pool){
  return {
    init:()=>pool.query(schema),
    async get(p){
      const {rows}=await pool.query("SELECT source,order_id,package_ids,expected_total_cents,status FROM conectenvios_cart_payment_attempts WHERE account_scope=$1 AND cart_id=$2",[p.accountScope,p.cartId]);
      return rows[0]||null;
    },
    async claim(p,key){
      const {rows}=await pool.query(`INSERT INTO conectenvios_cart_payment_attempts
        (account_scope,cart_id,source,order_id,package_ids,expected_total_cents,idempotency_key,status)
        VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,'CLAIMED') ON CONFLICT(account_scope,cart_id) DO NOTHING RETURNING cart_id`,
        [p.accountScope,p.cartId,p.source,p.orderId,JSON.stringify(p.packageIds),p.expectedTotalCents,key]);
      return rows.length===1;
    },
    finish(p,status){
      return pool.query(`UPDATE conectenvios_cart_payment_attempts SET status=$5,updated_at=NOW()
        WHERE account_scope=$1 AND cart_id=$2 AND source=$3 AND order_id=$4 AND status<>'CONFIRMED'`,
        [p.accountScope,p.cartId,p.source,p.orderId,status]);
    }
  };
}
module.exports={settleWalletCart,createWalletPaymentRepository};
