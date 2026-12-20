"use strict";
// Portal autenticado da transportadora. Nenhum acesso às sessões do Balcão.
(()=>{
 const write=(id,value)=>$("#"+id).textContent=value;
 const empty='<div class="empty-state">Nenhum registro no período.</div>';
 const row=(label,value)=>'<div class="list-item"><span>'+esc(label)+'</span><strong>'+esc(value)+'</strong></div>';
 const group=(rows,key,metric)=>{
   const totals=new Map();
   for(const r of rows){
     const name=r[key]||"Venda direta";
     totals.set(name,(totals.get(name)||0)+Number(r[metric]));
   }
   return [...totals].sort((a,b)=>b[1]-a[1]);
 };
 const summary=(target,rows,key,metric="count")=>{
   $("#"+target).innerHTML=group(rows,key,metric).slice(0,10).map(([k,n])=>row(freightLabels[k]||k,metric==="count"?n:money(n))).join("")||empty;
 };
 function range(prefix){
   const today=new Date(new Date().toLocaleString("en-US",{timeZone:"America/Sao_Paulo"}));
   const date=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
   const mode=$("#"+prefix+"Period").value;
   const from=$("#"+prefix+"From"),to=$("#"+prefix+"To");
   [from,to].forEach(el=>el.parentElement.classList.toggle("hidden",mode!=="custom"));
   if(mode==="custom")return [from.value,to.value];
   to.value=date(today);
   if(mode==="month")today.setDate(1);
   else if(mode==="year")today.setMonth(0,1);
   else if(mode.endsWith("d"))today.setDate(today.getDate()-parseInt(mode,10)+1);
   from.value=date(today);
   return [from.value,to.value];
 }
 function draw(id,rows){
   const canvas=$("#"+id),ctx=canvas.getContext("2d");
   const data=group(rows,"day","gross").sort(([a],[b])=>a.localeCompare(b));
   const width=canvas.width=Math.max(240,canvas.clientWidth),height=canvas.height=205;
   ctx.fillStyle="#746b72";ctx.font="12px sans-serif";
   if(!data.length){ctx.fillText("Nenhum registro no período.",10,30);return;}
   const max=Math.max(...data.map(d=>d[1]),1),step=width/data.length;
   data.forEach(([day,value],idx)=>{
     const h=145*value/max,x=step*idx;
     ctx.fillStyle=state.brand.primary||"#d7083b";
     ctx.fillRect(x+step*.1,height-28-h,step*.8,h);
     if(step>42||idx%Math.ceil(55/step)===0){
       ctx.fillStyle="#746b72";ctx.fillText(day.slice(5).split("-").reverse().join("/"),x,height-8);
       if(step>90)ctx.fillText(money(value),x,height-35-h);
     }
   });
 }
 const versions={};
 async function report(cash){
   const prefix=cash?"cashAnalytics":"analytics";
   const version=versions[prefix]=(versions[prefix]||0)+1;
   const [from,to]=range(prefix);
   if(!from||!to||from>to)return errorText("Confira o período selecionado.");
   const params=new URLSearchParams({from,to,point:$("#"+prefix+"Store").value});
   const response=await api("/api/wl/report?"+params);
   if(versions[prefix]!==version)return;
   const method=$("#"+prefix+"Payment").value;
   let rows=response.rows.filter(r=>!method||r.method===method);
   const paymentRows=()=>group(rows,"method","gross").map(([k,n])=>row(wlPaymentLabel(k),money(n))).join("")||empty;
   for(const [suffix,key,all] of [["Carrier","carrier","Todas"],["Service","service","Todos"]]){
     const select=$("#"+prefix+suffix);
     if(!select)continue;
     const current=select.value;
     select.innerHTML='<option value="">'+all+'</option>'+[...new Set(rows.map(r=>r[key]).filter(Boolean))].map(v=>'<option>'+esc(v)+'</option>').join("");
     if([...select.options].some(o=>o.value===current))select.value=current;
     if(select.value)rows=rows.filter(r=>r[key]===select.value);
   }
   const sum=key=>rows.reduce((n,r)=>n+Number(r[key]),0);
   const count=sum("count"),gross=sum("gross"),earnings=sum("earnings"),share=sum("share");
   draw(cash?"cashRevenueChart":"dashboardRevenueChart",rows);
   if(cash){
     write("cashTotalEarnings",money(earnings));write("cashSalesEarnings",money(share));
     write("cashExtraEarnings",money(gross));write("cashPendingRemittance",count);
     $("#cashPaymentBreakdown").innerHTML=paymentRows();
     $("#cashSummaryList").innerHTML=row("Ticket médio",money(count?gross/count:0))+row("Comissão total da rede",money(earnings+share));
     $("#cashMovementsList").innerHTML=rows.slice(0,25).map(r=>row(r.day.split("-").reverse().join("/")+" · "+r.carrier+" · "+r.count+" envio(s)",money(r.gross))).join("")||empty;
   }else{
     write("analyticsGross",money(gross));write("analyticsOrders",count);
     write("analyticsPackagesCaption",count+" pacote(s)");write("analyticsTicket",money(count?gross/count:0));
     write("analyticsCustomers",new Set(rows.map(r=>r.customer)).size);
     write("analyticsPostalRevenue",money(earnings));write("analyticsPointRevenue",money(share));
     summary("analyticsCarriersList",rows,"carrier","gross");
     summary("analyticsTopCustomers",rows,"customer");summary("analyticsDestinations",rows,"city");
     summary("analyticsServicesList",rows,"service");summary("analyticsStoresList",rows,"point","gross");
     summary("analyticsStatusesList",rows,"status");
     $("#analyticsPaymentsList").innerHTML=paymentRows();
   }
 }
 const safe=fn=>async(...args)=>{try{await fn(...args);}catch(e){errorText(e.message);}};
 for(const [key,btn] of [["analytics","refreshAnalyticsBtn"],["cashAnalytics","refreshCashBtn"]]){
   const refresh=safe(()=>report(key==="cashAnalytics"));
   $("#"+btn).onclick=refresh;
   $$('select[id^="'+key+'"],input[id^="'+key+'"]').forEach(el=>el.onchange=refresh);
 }
 let stock=[],receiptKey,stockVersion=0;
 async function inventory(){
   const version=++stockVersion;
   const result=await api("/api/wl/inventory?point="+encodeURIComponent($("#stockPoint").value));
   if(version!==stockVersion)return;
   stock=result.products;
   $("#inventoryProduct").innerHTML=selectOptions(stock,"Selecione o produto","");
   $("#inventoryList").innerHTML=stock.map(p=>row(p.name+" · "+money(p.unit_price),Number(p.quantity).toLocaleString("pt-BR"))).join("")||empty;
   $("#inventoryMovementsList").innerHTML=result.entries.map(e=>row([new Date(e.created_at).toLocaleDateString("pt-BR"),e.name,e.lot,e.note].filter(Boolean).join(" · "),Number(e.quantity).toLocaleString("pt-BR"))).join("")||empty;
 }
 $("#inventoryReceiveForm").oninput=()=>{receiptKey=null;};
 $("#inventoryReceiveForm").onsubmit=safe(async e=>{
   e.preventDefault();
   const btn=e.target.querySelector("button");
   if(btn.disabled)return;
   btn.disabled=true;
   try{
     receiptKey=receiptKey||crypto.randomUUID();
     await api("/api/wl/inventory",{method:"POST",body:JSON.stringify({product:$("#inventoryProduct").value,
       point:$("#stockPoint").value,quantity:$("#inventoryQuantity").value,lot:$("#inventoryLotCode").value,
       note:$("#inventoryNote").value,requestId:receiptKey})});
     receiptKey=null;
     for(const field of ["Quantity","LotCode","Note"])$("#inventory"+field).value="";
     await inventory();
   }finally{btn.disabled=false;}
 });
 $("#stockPoint").onchange=$("#refreshInventoryBtn").onclick=safe(inventory);
 $("#exportInventoryBtn").onclick=()=>{
   const field=s=>'"'+String(s).replace(/^\s*[=+@-]/,"'$&").replaceAll('"','""')+'"';
   const csv=["Produto;Preço;Entradas",...stock.map(p=>[p.name,p.unit_price,p.quantity].map(field).join(";"))].join("\r\n");
   const a=document.createElement("a");a.download="estoque.csv";
   a.href=URL.createObjectURL(new Blob(["\uFEFF",csv],{type:"text/csv"}));a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
 };
 $("#copyReferralLinkBtn").onclick=safe(async()=>{await navigator.clipboard.writeText($("#referralLink").value);$("#copyReferralLinkBtn").textContent="Link copiado";});
 $("#changePasswordBtn").onclick=()=>{
   $("#passwordPanel").classList.toggle("hidden",!state.account.mustChangePassword&&!$("#passwordPanel").classList.contains("hidden"));
   $("#passwordPanel").scrollIntoView();
 };
 $("#clientSearch").oninput=renderClients;
 $("#refreshStaff").onclick=loadUsers;
 $$("[data-go]").forEach(btn=>btn.onclick=()=>activate(btn.dataset.go==="quote"?"quotes":btn.dataset.go));
 $("#clearOrderFilters").onclick=()=>{state.scan="";state.freightPage=0;$("#freteSearch").value=$("#freteFilter").value=$("#fretePayment").value="";loadPostings();};
 $("#scannerLaunch").onclick=()=>{
   $("#scanPhoto").classList.toggle("hidden",!window.BarcodeDetector);
   $("#scanForm").reset();$("#wlScanner").showModal();
 };
 $("#closeScan").onclick=()=>$("#wlScanner").close();
 $("#scanImage").onchange=safe(async e=>{
   const file=e.target.files[0];
   if(!file)return;
   const bitmap=await createImageBitmap(file);
   try{
     const [result]=await new BarcodeDetector().detect(bitmap);
     if(!result)throw Error("Código não localizado. Digite o rastreio.");
     $("#scanValue").value=result.rawValue.slice(0,100);
   }finally{bitmap.close();}
 });
 $("#scanForm").onsubmit=e=>{
   e.preventDefault();state.scan=$("#scanValue").value.trim();
   $("#freteSearch").value=state.scan;$("#freteFilter").value=$("#fretePayment").value="";
   state.freightPage=0;$("#wlScanner").close();activate("fretes");
 };
 window.wlPanel=safe(async name=>{
   if(state.account.role!=="WL_MASTER"||state.account.mustChangePassword)return;
   if(name==="overview"||name==="cash")await report(name==="cash");
   if(name==="inventory")await inventory();
   if(name==="referrals"){
     $("#referralLink").value=$("#wlCustomerPortalLink").href;
     const result=await api("/api/wl/referrals");
     write("refClients",result.length);
     write("refShipments",result.reduce((n,r)=>n+Number(r.count),0));
     $("#referredClientsList").innerHTML=result.map(r=>row(r.name,r.count+" envio(s)")).join("")||empty;
   }
 });
})();

(()=>{
 let doc=null,version=0;
 const mode=()=>$('input[name=fiscalSourceMode]:checked').value;
 function clear(){
   version++;
   doc=null;
   $("#fiscalPhysicalConfirmed").checked=false;
   $("#fiscalImportSummary").classList.add("hidden");
   $("#fiscalPhysicalConfirmation").classList.add("hidden");
   $("#quoteForm").dispatchEvent(new Event("input"));
   for(const [id,kind] of [["Manual","MANUAL"],["Authorized","AUTHORIZED"],["Xml","XML"]])
     $("#fiscal"+id+"Panel").classList.toggle("hidden",mode()!==kind);
 }
 window.wlClearDocument=()=>{
   $('input[value="MANUAL"]').checked=true;
   $("#fiscalAccessKey").value=$("#fiscalXmlFile").value="";
   $("#fiscalLookupConsent").checked=false;
   clear();
 };
 function use(data){
   if(data.volumeCount>1)throw Error("Este portal aceita uma caixa por postagem. Confira a quantidade de volumes.");
   if(data.type==="DCE"&&data.items?.length>50)throw Error("Máximo de 50 itens por postagem.");
   doc=data;
   $("#quoteOrigin").value=cep(data.sender.cep);
   $("#quoteDestination").value=cep(data.recipient.cep);
   $("#quoteDeclaredValue").value=data.declaredValue||"";
   $("#quoteWeight").value=data.grossWeightKg||"";
   $("#fiscalImportSummary").textContent=[data.type,data.sender.name+" → "+data.recipient.name,money(data.declaredValue),"Confira os dados antes de cotar."].join(" · ");
   $("#fiscalImportSummary").classList.remove("hidden");
   $("#fiscalPhysicalConfirmation").classList.remove("hidden");
 }
 $$("input[name=fiscalSourceMode],#fiscalAccessKey,#fiscalDocumentType,#fiscalLookupConsent").forEach(el=>el.oninput=clear);
 $("#fiscalXmlFile").onchange=async e=>{
   clear();
   const file=e.target.files[0],current=version;
   if(!file)return;
   try{
     if(file.size>3000000)throw Error("O XML excede 3 MB.");
     const data=window.PostalFiscalDocument.parse(await file.text());
     if(current===version)use(data);
   }catch(e){errorText(e.message);}
 };
 $("#fiscalLookupBtn").onclick=async e=>{
   clear();
   const current=version;
   e.target.disabled=true;
   try{
     const result=await api("/api/wl/fiscal-lookup",{method:"POST",body:JSON.stringify({
       type:$("#fiscalDocumentType").value,key:digit($("#fiscalAccessKey").value),consent:$("#fiscalLookupConsent").checked
     })});
     if(current===version)use(result.document);
   }catch(error){errorText(error.message);}finally{e.target.disabled=false;}
 };
 window.wlFiscalReady=()=>{
   if(mode()==="MANUAL")return true;
   if(!doc||!$("#fiscalPhysicalConfirmed").checked){errorText("Carregue o documento e confirme os dados físicos ou selecione preenchimento manual.");return false;}
   return true;
 };
 window.wlFillDocument=(form,add)=>{
   if(!doc)return;
   for(const key of ["sender","recipient"]){
     for(const [field,value] of Object.entries(doc[key])){
       const el=form.elements.namedItem(key+"_"+field);
       if(el)el.value=value||"";
     }
   }
   if(doc.type==="NFE"){
     form.elements.doc.value="invoice";form.onchange();form.elements.invoice.value=doc.key;
   }else if(doc.items?.length){
     const box=form.querySelector("[data-items]");
     doc.items.forEach((item,i)=>{
       if(i)add();
       for(const k of ["description","quantity","value"])box.children[i].querySelector('[name="'+k+'"]').value=item[k];
     });
     box.oninput();
   }
 };
})();
