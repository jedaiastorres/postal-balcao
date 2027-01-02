"use strict";
const sync=require("./shipment_sync");
const {reconcilePackage}=require("./provider_mcp");
const {createBrowserQueue,budgetConfig,schema:budgetSchema}=require("./provider_browser_queue");
const {settleWalletCart,createWalletPaymentRepository}=require("./provider_wallet_payment");
const ORIGIN="https://app.conectenvios.com.br";
const numericId=v=>/^[1-9][0-9]{0,17}$/.test(String(v||""));
const safeCents=v=>{
  // JSON decimal or decimal string. No thousands separators, rounding or floats beyond cents.
  const s=String(v??"");
  if(!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,2})?$/.test(s))return null;
  const [whole,fraction=""]=s.split(".");
  const n=Number(whole)*100+Number(fraction.padEnd(2,"0"));
  return Number.isSafeInteger(n)?n:null;
};
const brl=n=>new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(n/100).replace(/\s/g," ");
const normalize=s=>String(s||"").replace(/\s+/g," ").trim();
const payload=r=>{
  if(!r?.data||r.data.error===true||typeof r.data!=="object")throw Error("PROVIDER_RESPONSE");
  return r.data.data??r.data;
};
const idsMatch=(a,b)=>a.length===b.length&&new Set(a).size===a.length&&new Set(b).size===b.length&&a.every(x=>b.includes(x));
async function inspectApi(provider,cartId,{mcp=reconcilePackage}={}){
  if(!numericId(cartId))throw Error("INVALID_CART");
  const cart=payload(await provider("/cart/"+cartId,{method:"GET",timeout:15000}));
  if(String(cart.id)!==cartId)throw Error("CART_MISMATCH");
  const packages=cart.packages??cart.package;
  if(!Array.isArray(packages)||!packages.length||packages.some(p=>!numericId(p.id)||p.cart_id!=null&&String(p.cart_id)!==cartId))throw Error("PACKAGES_MISMATCH");
  const packageIds=packages.map(p=>String(p.id));
  if(new Set(packageIds).size!==packageIds.length)throw Error("PACKAGES_DUPLICATE");
  const prices=packages.map(p=>safeCents(p.postal_service_price));
  if(prices.some(v=>v===null||v<=0))throw Error("PRICE_UNVERIFIED");
  const totalCents=prices.reduce((a,b)=>a+b,0);
  if(!Number.isSafeInteger(totalCents))throw Error("PRICE_UNVERIFIED");
  // Use the same authenticated REST / read-only MCP reconciliation as the
  // shipment workers, including before and after a possible wallet debit.
  // A paid package discovered here must never trigger a new browser payment.
  await sync.enrichCart(cart,cartId,provider,mcp);
  const paidStates=packages.map(p=>sync.cartPayment({},[p]));
  const aggregate=sync.cartPayment(cart,[]);
  if((paidStates.includes(true)&&!paidStates.every(v=>v===true))||
     (aggregate===true&&paidStates.includes(false))||
     (aggregate===false&&paidStates.includes(true)))throw Error("PARTIAL_PAYMENT");
  const paid=sync.cartPayment(cart,packages);
  const balance=payload(await provider("/user/balance",{method:"GET",timeout:15000}));
  const balanceCents=safeCents(balance.balance);
  if(balanceCents===null)throw Error("BALANCE_UNVERIFIED");
  return {cartId,packageIds,totalCents,balanceCents,paymentState:paid===true?"PAID":paid===false?"UNPAID":"UNKNOWN"};
}

function config(env=process.env){
  const mode=String(env.CONECTENVIOS_BROWSER_MODE||"OFF").toUpperCase();
  const since=Date.parse(env.CONECTENVIOS_BROWSER_FROM||"");
  const account=String(env.CONECTENVIOS_BROWSER_ACCOUNT||"").trim();
  // No implicit activation. LIVE requires explicit acknowledgement after homologation.
  const live=mode==="LIVE"&&env.CONECTENVIOS_BROWSER_LIVE_ACK==="VERIFIED_PROVIDER_AND_SESSION"&&
    env.CONECTENVIOS_BROWSER_FINANCIAL_ACK==="WITHIN_EXISTING_PLAN_VERIFIED";
  return {mode:mode==="DRY_RUN"?"DRY_RUN":live?"LIVE":"OFF",since,account,budget:budgetConfig(env)};
}

async function openBrowserSession(){
  const state=process.env.CONECTENVIOS_BROWSER_STORAGE_STATE;
  if(!state)throw Error("BROWSER_SESSION_MISSING");
  let storageState;
  try{storageState=JSON.parse(state);}catch{throw Error("BROWSER_SESSION_INVALID");}
  if(!Array.isArray(storageState.cookies)||!storageState.cookies.length)throw Error("BROWSER_SESSION_INVALID");
  const {chromium}=require("playwright-core");
  const browser=await chromium.launch({headless:true,timeout:15000,args:["--disable-dev-shm-usage"],executablePath:process.env.CONECTENVIOS_BROWSER_EXECUTABLE||"/usr/bin/chromium"});
  try {
    const context=await browser.newContext({storageState,locale:"pt-BR",acceptDownloads:false});
    const page=await context.newPage();
    page.setDefaultTimeout(10000);
    return {page,close:()=>browser.close()};
  }catch(e){await browser.close();throw e;}
}

// Never copy cookies from a chat/browser profile. The deployment uses a separate
// authorized session secret and treats expiry/challenges as a hard stop.
async function inspectPage(page,cartId,expectedTotalCents,account,{click=false}={}){
  if(!numericId(cartId)||!Number.isSafeInteger(expectedTotalCents)||expectedTotalCents<=0||!account)throw Error("INVALID_CHECKOUT");
  const url=ORIGIN+"/cart/"+cartId;
  await page.goto(url,{waitUntil:"domcontentloaded",timeout:20000});
  if(page.url()!==url)throw Error("BROWSER_NAVIGATION_MISMATCH");
  // Payment is allowed only on the intended logged-in account & exact cart.
  const accountControl=page.getByText(account,{exact:true});
  if(await accountControl.count()!==1||!await accountControl.isVisible())throw Error("BROWSER_ACCOUNT_UNVERIFIED");
  const pending=page.getByText("Aguardando pagamento",{exact:true});
  if(await pending.count()!==1||!await pending.isVisible())throw Error("BROWSER_STATUS_UNVERIFIED");
  const sufficient=page.getByText("Seus créditos cobrem o total. Nenhuma cobrança extra.",{exact:true});
  if(await sufficient.count()!==1||!await sufficient.isVisible())throw Error("BROWSER_FUNDS_UNVERIFIED");
  const money=brl(expectedTotalCents);
  const button=page.getByRole("button",{name:new RegExp("^PAGAR COM CRÉDITOS\\s*·\\s*"+money.replace(/[.*+?^$${}()|[\]\\]/g,"\\$&").replace(/ /g,"\\s*")+"$","i")});
  if(await button.count()!==1||!await button.isVisible()||!await button.isEnabled())throw Error("BROWSER_PRICE_UNVERIFIED");
  const observed=normalize(await button.innerText());
  if(observed.toUpperCase()!==normalize("PAGAR COM CRÉDITOS · "+money).toUpperCase())throw Error("BROWSER_PRICE_UNVERIFIED");
  if(page.url()!==url)throw Error("BROWSER_NAVIGATION_MISMATCH");
  if(click){
    // A single click, never a second click or retry/confirmation on ambiguous response.
    // Browser navigation or timeouts after this point do not imply failure.
    await button.click({timeout:10000});
  }
  return {checked:true,clicked:click};
}

function createBrowserAdapter({provider,account,openSession=openBrowserSession,getPage,mcp=reconcilePackage}){
  async function withPage(p,click){
    if(getPage)return inspectPage(await getPage(),p.cartId,p.expectedTotalCents,account,{click});
    const session=await openSession();
    try{return await inspectPage(session.page,p.cartId,p.expectedTotalCents,account,{click});}
    finally{await session.close();}
  }
  return {
    // Browser checkout is NOT an atomic API. The database journal guarantees
    // one local invocation, not third-party/manual concurrency.
    supportsGuardedBrowser:true,
    async inspect(cartId){return inspectApi(provider,cartId,{mcp});},
    async preflight(p){
      const c=await inspectApi(provider,p.cartId,{mcp});
      if(c.paymentState==="PAID")return c;
      if(!idsMatch(c.packageIds,p.packageIds)||c.totalCents!==p.expectedTotalCents||
        c.balanceCents<c.totalCents)throw Error("CHECKOUT_DIVERGENCE");
      await withPage(p,false);
      return {...c,paymentState:"UNPAID"};
    },
    async payExistingCart(p){
      const c=await inspectApi(provider,p.cartId,{mcp});
      if(c.paymentState==="PAID")return;
      if(!idsMatch(c.packageIds,p.packageIds)||c.totalCents!==p.expectedTotalCents||
        c.balanceCents<c.totalCents)throw Error("CHECKOUT_DIVERGENCE");
      return withPage(p,true);
    }
  };
}
function createHybridCheckout({pool,provider,env=process.env,openSession=openBrowserSession}){
  const cfg=config(env);
  const repository=pool?createWalletPaymentRepository(pool):null;
  const enabled=cfg.mode!=="OFF"&&Number.isFinite(cfg.since)&&!!cfg.account&&!!pool&&!!cfg.budget;
  let initialized=false;
  const queue=enabled?createBrowserQueue({pool,budget:cfg.budget,openSession,onLease:stats=>console.log("CONECTENVIOS_BROWSER_USAGE",JSON.stringify(stats)),async run(p,getPage){
      const adapter=createBrowserAdapter({provider,account:cfg.account,getPage});
      if(cfg.mode==="DRY_RUN"){
        try{
          const c=await adapter.preflight(p);
          if(!idsMatch(c.packageIds,p.packageIds)||c.totalCents!==p.expectedTotalCents)return {status:"REVIEW"};
          return {status:c.paymentState==="PAID"?"ALREADY_PAID":"DRY_RUN_READY"};
        }catch(e){return {status:e.message==="BROWSER_BUDGET_EXHAUSTED"?"BUDGET_EXHAUSTED":"REVIEW"};}
      }
      return settleWalletCart(p,{enabled:true,repository,provider:adapter,allowGuardedBrowser:true});
  }}):null;
  return {
    enabled,
    mode:cfg.mode,
    async init(){
      if(enabled){await pool.query(budgetSchema);if(cfg.mode==="LIVE")await repository.init();initialized=true;}
    },
    eligible(paidAt){return enabled&&Number.isFinite(Date.parse(paidAt))&&Date.parse(paidAt)>=cfg.since;},
    async process(p){
      if(!enabled||!initialized)return {status:"DISABLED"};
      if(p.customerPaymentConfirmed!==true||p.isSimulation!==false||!this.eligible(p.paidAt))return {status:"INELIGIBLE"};
      return queue.enqueue(p);
    }
  };
}
module.exports={safeCents,inspectApi,inspectPage,createBrowserAdapter,createHybridCheckout,config};

