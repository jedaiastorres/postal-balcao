"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {existsSync}=require("node:fs");
const {inspectPage}=require("../provider_browser_checkout");
// GitHub-hosted Linux CI uses the browser already installed in its image; no
// new service, browser subscription or download. Local execution is opt-in.
// Intercept ALL requests, not a real provider session.
const ci=process.env.GITHUB_ACTIONS==="true"&&process.platform==="linux";
test("Chromium real em página local interceptada, sem rede e sem débito",{
 skip:!ci&&process.env.POSTAL_CHROMIUM_TEST!=="1"
},async()=>{
 const {chromium}=require("playwright-core");
 const executablePath=process.env.CONECTENVIOS_BROWSER_EXECUTABLE||
   (ci?["/usr/bin/google-chrome","/usr/bin/google-chrome-stable","/usr/bin/chromium","/usr/bin/chromium-browser"].find(existsSync):"/usr/bin/chromium");
 assert.ok(executablePath,"Chromium/Chrome ausente no runner; homologação de navegador não concluída");
 const browser=await chromium.launch({headless:true,timeout:15000,executablePath,args:["--disable-dev-shm-usage"]});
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

