"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {inspectPage}=require("../provider_browser_checkout");
// Explicit opt-in; intercept ALL requests, not a real provider session.
test("Chromium real em página local interceptada, sem rede e sem débito",{
 skip:process.env.POSTAL_CHROMIUM_TEST!=="1"
},async()=>{
 const {chromium}=require("playwright-core");
 const browser=await chromium.launch({headless:true,timeout:15000,executablePath:process.env.CONECTENVIOS_BROWSER_EXECUTABLE||"/usr/bin/chromium"});
 try{
  const page=await browser.newPage();
  await page.route("**/*",route=>route.request().url()==="https://app.conectenvios.com.br/cart/190311"
    ?route.fulfill({status:200,contentType:"text/html; charset=utf-8",body:'<span>POSTAL TESTE</span><span>Aguardando pagamento</span><span>Seus créditos cobrem o total. Nenhuma cobrança extra.</span><button onclick="window.clicked=(window.clicked||0)+1">PAGAR COM CRÉDITOS · R$ 200,60</button>'})
    :route.abort());
  await inspectPage(page,"190311",20060,"POSTAL TESTE");
  assert.equal(await page.evaluate(()=>window.clicked||0),0);
  await inspectPage(page,"190311",20060,"POSTAL TESTE",{click:true});
  assert.equal(await page.evaluate(()=>window.clicked||0),1);
 }finally{await browser.close();}
});
