(() => {
  const client = {
    walletBalance: 0,
    walletTransactions: [],
    walletTopups: [],
    points: [],
    collections: [],
    connections: [],
    adminStores: [],
    pickupCoords: null,
    operations: [],
    selectedOperations: new Set(),
    opsStatus: "",
    pointClients: [],
    savedAddresses: [],
    defaultSender: {},
    pendingImport: null,
    bulkRows: [], bulkBusy:false
  };

  function isClient(){ return state.user?.role === "CLIENT"; }
  function isPoint(){ return ["STORE_OWNER","STORE_CLERK","OPS"].includes(state.user?.role); }

  function initRegistration(){
    const params=new URLSearchParams(location.search);
    const ref=params.get("ref")||"";
    if(["woocommerce","nuvemshop"].includes(String(params.get("integration")||"").toLowerCase())){
      setTimeout(()=>toast("Autorização da loja recebida. Abra Integrações para conferir a sincronização."),300);
    }
    if(ref){
      $("#clientReferralCode").value=ref;
      $("#clientReferralNotice").textContent="Cadastro vinculado ao ponto indicador "+ref+".";
      $("#clientReferralNotice").classList.remove("hidden");
    }
    if(location.pathname==="/cliente"||ref){
      $("#loginForm").classList.add("hidden");
      $("#clientRegisterForm").classList.remove("hidden");
    }
    $("#clientRegisterToggle")?.addEventListener("click",()=>{
      $("#loginForm").classList.add("hidden"); $("#clientRegisterForm").classList.remove("hidden");
    });
    $("#backToLoginBtn")?.addEventListener("click",()=>{
      $("#clientRegisterForm").classList.add("hidden"); $("#loginForm").classList.remove("hidden");
    });
    $("#clientRegisterForm")?.addEventListener("submit",async e=>{
      e.preventDefault();
      const btn=e.currentTarget.querySelector("button[type='submit']");
      btn.disabled=true; btn.textContent="Criando...";
      try{
        await api("/api/client/register",{method:"POST",body:JSON.stringify({
          name:$("#clientRegisterName").value.trim(),
          email:$("#clientRegisterEmail").value.trim(),
          document:$("#clientRegisterDocument").value,
          phone:$("#clientRegisterPhone").value,
          password:$("#clientRegisterPassword").value,
          referralCode:$("#clientReferralCode").value
        })});
        $("#loginEmail").value=$("#clientRegisterEmail").value.trim();
        $("#loginPassword").value=$("#clientRegisterPassword").value;
        $("#clientRegisterForm").classList.add("hidden"); $("#loginForm").classList.remove("hidden");
        toast("Conta criada. Entre com seu e-mail e senha.");
      }catch(err){toast(err.message,"error");}
      finally{btn.disabled=false;btn.textContent="Criar minha conta";}
    });
  }

  async function onShowApp(user){
    const clientMode=user?.role==="CLIENT";
    client.pointClients=[];
    $("#pointClientsList")?.replaceChildren();
    $("#pointCollectionClient")?.replaceChildren(new Option("Informar cliente manualmente",""));
    $("#referredClientForm")?.reset();
    $("#pointCollectionForm")?.reset();
    if($("#pointCollectionForm"))delete $("#pointCollectionForm").dataset.requestKey;
    $("#pointClientRegistrationResult")?.classList.add("hidden");
    if($("#pointClientRegistrationResult"))$("#pointClientRegistrationResult").textContent="";
    $("#pointQuoteActions")?.classList.toggle("hidden",!["STORE_OWNER","STORE_CLERK"].includes(user?.role)||!user?.storeId);
    $("#scannerLaunch")?.classList.toggle("hidden",clientMode);
    $("#clientNavSection")?.classList.toggle("hidden",!clientMode);
    $("#clientTopBalance")?.classList.toggle("hidden",!clientMode);
    document.querySelector('[data-view="inventory"]')?.classList.toggle("hidden",clientMode||!["ADMIN","STORE_OWNER","OPS"].includes(user?.role));
    document.querySelector('[data-view="orders"]')?.classList.toggle("hidden",clientMode);
    document.querySelector('[data-view="credit"]')?.classList.toggle("hidden",clientMode||!["ADMIN","STORE_OWNER","STORE_CLERK"].includes(user?.role));
    document.querySelector('[data-view="cash"]')?.classList.toggle("hidden",clientMode||!["ADMIN","STORE_OWNER"].includes(user?.role));
    document.querySelector('[data-view="clients"]')?.classList.toggle("hidden",!["STORE_OWNER","STORE_CLERK"].includes(user?.role));
    document.querySelector('[data-view="receive"]')?.classList.toggle("hidden",clientMode);
    document.querySelector('[data-view="returns"]')?.classList.toggle("hidden",clientMode);
    document.querySelector('[data-view="referrals"]')?.classList.toggle("hidden",user?.role!=="STORE_OWNER");
    document.querySelector('[data-view="collections"]')?.classList.toggle("hidden",!["ADMIN","STORE_OWNER","STORE_CLERK","OPS","CLIENT"].includes(user?.role));
    document.querySelector('[data-view="connections"]')?.classList.toggle("hidden",!clientMode);
    document.querySelector('[data-view="wallet"]')?.classList.toggle("hidden",!clientMode);
    document.querySelector('[data-view="clientProfile"]')?.classList.toggle("hidden",!clientMode);
    $("#savedSenderWrap")?.classList.toggle("hidden",!clientMode);
    $("#savedRecipientWrap")?.classList.toggle("hidden",!clientMode);

    document.querySelector('[data-view="dashboard"]')?.classList.toggle("hidden",clientMode);
    if(clientMode){
      $("#partnerEmail").textContent=user.name||user.email;
      $("#clientTopBalance")?.classList.remove("hidden");
      $(".page-kicker").textContent="POSTAL SERVIÇOS · CLIENTE";
      const badge=$("#apiBadge");
      badge.className="status-badge connected";
      badge.innerHTML='<span class="dot"></span> Rede Postal conectada';
      $("#quoteModeLabel").textContent="Cotação Postal em tempo real";
      const quoteText=document.querySelector("#quoteView .quote-head p");
      if(quoteText) quoteText.textContent="Compare transportadoras, escolha o melhor frete e pague com seu saldo Postal.";
      await loadClientHome();
      await loadProfile().catch(error=>console.warn("Cadastro indisponível:",error.message));
      navigate("clientHome");
    }
  }

  async function loadClientHome(){
    if(!isClient())return;
    try{
      const d=await api("/api/client/dashboard");
      client.walletBalance=Number(d.balance||0);
      $("#clientBalance").textContent=money(d.balance);
      $("#clientImportedOrders").textContent=d.importedOrders||0;
      $("#clientReadyToShip").textContent=d.readyToShip||0;
      $("#clientSentOrders").textContent=d.sentOrders||0;
      $("#clientTopBalance strong").textContent=money(d.balance);
    }catch(err){toast(err.message,"error");}
  }


  function opsStatusMeta(status){
    return ({
      IMPORTED:["Importado","muted"],
      AWAITING_PAYMENT:["Aguardando pagamento","warning"],
      READY_TO_SHIP:["Pronto para envio","success"],
      PROVIDER_PENDING:["Processando etiqueta","warning"],
      SENT:["Enviado","info"]
    })[status]||[status||"—","muted"];
  }

  function visibleOperations(){
    const q=String($("#clientOpsSearch")?.value||"").trim().toLowerCase();
    const source=String($("#clientOpsSourceFilter")?.value||"");
    return (client.operations||[]).filter(item=>{
      if(client.opsStatus&&item.status!==client.opsStatus)return false;
      if(source&&String(item.sourcePlatform||"")!==source)return false;
      if(!q)return true;
      const hay=[
        item.externalOrderId,item.sourceOrderId,item.customerName,item.trackingCode,
        item.sourcePlatform,item.destination,item.id
      ].map(x=>String(x||"").toLowerCase()).join(" ");
      return hay.includes(q);
    });
  }

  function updateBulkBar(){
    const count=client.selectedOperations.size;
    $("#clientSelectedCount").textContent=count;
    $("#clientBulkBar").classList.toggle("hidden",!count);
    const visible=visibleOperations();
    const selectable=visible.filter(x=>x.kind==="SHIPMENT"||x.kind==="IMPORTED");
    $("#clientOpsSelectAll").checked=Boolean(selectable.length)&&selectable.every(x=>client.selectedOperations.has(x.id));
  }

  function renderOperations(){
    const items=visibleOperations();
    const host=$("#clientOpsRows");
    if(!host)return;
    host.innerHTML="";
    if(!items.length){
      host.innerHTML='<tr><td colspan="8"><div class="empty-state">Nenhum pedido neste filtro.</div></td></tr>';
      updateBulkBar(); return;
    }

    items.forEach(item=>{
      const [statusLabel,tone]=opsStatusMeta(item.status);
      const row=document.createElement("tr");
      row.className="client-ops-row";
      const orderCode=item.kind==="IMPORTED"
        ?("#"+escapeHtml(item.externalOrderId||String(item.id).slice(0,8)))
        :("#"+escapeHtml(item.sourceOrderId||String(item.id).slice(0,8).toUpperCase()));
      const source=escapeHtml(item.sourcePlatform||"POSTAL");
      const total=item.kind==="SHIPMENT"?money(item.total):"—";
      row.innerHTML=`
        <td class="check-col"><input type="checkbox" data-op-select="${escapeHtml(item.id)}" ${client.selectedOperations.has(item.id)?"checked":""} /></td>
        <td><strong>${orderCode}</strong><small>${source}</small></td>
        <td><strong>${escapeHtml(item.customerName||"—")}</strong><small>${escapeHtml(item.destination||item.sourceConnection||"")}</small></td>
        <td><span class="source-pill">${source}</span></td>
        <td><span class="order-status ${tone}">${escapeHtml(statusLabel)}</span><small>${escapeHtml(item.internalStatus||item.sourceStatus||"")}</small></td>
        <td><strong>${total}</strong></td>
        <td><strong class="tracking-mini">${escapeHtml(item.trackingCode||"—")}</strong></td>
        <td class="row-action-cell"></td>`;
      const actions=row.querySelector(".row-action-cell");
      if(item.kind==="IMPORTED"){
        const btn=document.createElement("button");btn.className="ghost";btn.type="button";btn.textContent="Preparar envio";
        btn.addEventListener("click",()=>prepareImportedOrder(item.id));
        actions.appendChild(btn);
      }else{
        if(item.status==="READY_TO_SHIP"&&!item.labelReady){
          const btn=document.createElement("button");btn.className="ghost";btn.type="button";btn.textContent="Emitir";
          btn.addEventListener("click",()=>bulkIssue([item.id]));
          actions.appendChild(btn);
        }
        if(item.labelReady){
          const btn=document.createElement("button");btn.className="ghost";btn.type="button";btn.textContent="Etiqueta";
          btn.addEventListener("click",()=>printLabels([item.id]));
          actions.appendChild(btn);
        }
        if(item.trackingCode&&!item.isSimulation){
          const btn=document.createElement("button");btn.className="ghost";btn.type="button";btn.textContent="Compartilhar rastreio";
          btn.addEventListener("click",async()=>{
            const url=new URL("/rastreio?codigo="+encodeURIComponent(item.trackingCode),location.origin).href;
            const message="Acompanhe seu envio Postal Serviços: "+url;
            try{
              if(navigator.share)await navigator.share({title:"Rastreio Postal Serviços",text:message,url});
              else if(navigator.clipboard?.writeText){
                await navigator.clipboard.writeText(message);toast("Rastreio copiado para compartilhar.");
              }else window.prompt("Copie o link de rastreio:",url);
            }catch(error){if(error?.name!=="AbortError")toast("Não foi possível compartilhar o rastreio.","error");}
          });
          actions.appendChild(btn);
        }
      }
      row.querySelector("[data-op-select]")?.addEventListener("change",e=>{
        if(e.target.checked)client.selectedOperations.add(item.id);else client.selectedOperations.delete(item.id);
        updateBulkBar();
      });
      host.appendChild(row);
    });
    updateBulkBar();
  }

  async function loadOperations(){
    if(!isClient())return;
    const d=await api("/api/client/operations");
    client.operations=d.items||[];
    client.walletBalance=Number(d.balance||0);
    $("#opsBalance").textContent=money(d.balance);
    $("#clientTopBalance strong").textContent=money(d.balance);
    $("#opsCountImported").textContent=d.counts?.imported||0;
    $("#opsCountAwaiting").textContent=d.counts?.awaitingPayment||0;
    $("#opsCountReady").textContent=d.counts?.readyToShip||0;
    $("#opsCountSent").textContent=d.counts?.sent||0;
    $("#opsCountAll").textContent=client.operations.length;
    const sources=[...new Set(client.operations.map(x=>x.sourcePlatform).filter(Boolean))].sort();
    $("#clientOpsSourceFilter").innerHTML='<option value="">Todas</option>'+sources.map(x=>`<option value="${escapeHtml(x)}">${escapeHtml(x)}</option>`).join("");
    renderOperations();
  }

  function exportOperations(){
    const rows=visibleOperations();
    if(!rows.length)return toast("Não há pedidos para exportar neste filtro.","error");
    const columns=[
      ["Código","externalOrderId"],["ID interno","id"],["Origem","sourcePlatform"],
      ["Cliente","customerName"],["Destino","destination"],["Status","status"],
      ["Rastreio","trackingCode"],["Valor (R$)","total"]
    ];
    const safeCell=value=>{
      if(typeof value==="number"&&Number.isFinite(value))return String(value).replace(".",",");
      let valueText=String(value??"");
      if(/^[\s]*[=+@-]/.test(valueText))valueText="'"+valueText;
      return '"'+valueText.replace(/"/g,'""')+'"';
    };
    const csv="\uFEFF"+[columns.map(([label])=>safeCell(label)).join(";"),
      ...rows.map(item=>columns.map(([label,key])=>safeCell(item[key]??"")).join(";"))].join("\r\n");
    const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
    const link=document.createElement("a");
    link.href=url;link.download="postal-pedidos-"+new Date().toISOString().slice(0,10)+".csv";
    document.body.appendChild(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),5000);
    toast(rows.length+" pedido(s) exportado(s).");
  }

  function normalizedImportedPayload(payload){
    const p=payload||{};
    const sender=p.sender||p.remetente||p.origin||p.from||p.shipping_from||{};
    const recipient=p.recipient||p.destinatario||p.destination||p.to||p.shipping_address||p.customer||{};
    const pack=p.package||p.parcel||p.volume||p.shipping_package||{};
    const products=p.items||p.products||p.line_items||[];
    const value=(obj,...keys)=>{for(const k of keys){if(obj&&obj[k]!=null&&obj[k]!=="")return obj[k];}return "";};
    const party=(obj)=>({
      name:value(obj,"name","nome","full_name"),
      document:value(obj,"document","cpfCnpj","cpf_cnpj","cpf","cnpj"),
      phone:value(obj,"phone","telefone","mobile"),
      cep:value(obj,"cep","zip","zipcode","postal_code"),
      address:value(obj,"address","logradouro","street","street_name"),
      number:value(obj,"number","numero","street_number"),
      neighborhood:value(obj,"neighborhood","bairro","district"),
      complement:value(obj,"complement","complemento"),
      city:value(obj,"city","cidade"),
      state:value(obj,"state","uf")
    });
    return {
      sender:party(sender),recipient:party(recipient),
      package:{
        weightKg:Number(value(pack,"weightKg","weight_kg")||0)||Number(value(pack,"weight","peso")||0),
        length:Number(value(pack,"length","comprimento")||0),
        width:Number(value(pack,"width","largura")||0),
        height:Number(value(pack,"height","altura")||0),
        declaredValue:Number(value(pack,"declaredValue","declared_value","value","valor")||0)
      },
      items:(Array.isArray(products)?products:[]).map(x=>({
        description:String(value(x,"description","name","nome","title")||"Produto"),
        quantity:Number(value(x,"quantity","qty","quantidade")||1),
        value:Number(value(x,"value","price","preco","unit_price")||0)
      })),
      invoiceNumber:String(p.invoiceNumber||p.invoice_number||p.nfe||"")
    };
  }

  async function prepareImportedOrder(id){
    try{
      const r=await api("/api/client/imported-orders/"+encodeURIComponent(id));
      const normalized=normalizedImportedPayload(r.order.payload||{});
      client.pendingImport={id:r.order.id,normalized,externalOrderId:r.order.externalOrderId,platform:r.order.platform};
      if(normalized.sender.cep)$("#cepOrigem").value=String(normalized.sender.cep).replace(/\D/g,"");
      if(normalized.recipient.cep)$("#cepDestino").value=String(normalized.recipient.cep).replace(/\D/g,"");
      if(normalized.package.weightKg)$("#peso").value=normalized.package.weightKg;
      if(normalized.package.length)$("#comprimento").value=normalized.package.length;
      if(normalized.package.width)$("#largura").value=normalized.package.width;
      if(normalized.package.height)$("#altura").value=normalized.package.height;
      if(normalized.package.declaredValue)$("#vlDeclarado").value=normalized.package.declaredValue;
      navigate("quote");
      toast("Pedido importado carregado. Confira dimensões e escolha o frete.");
    }catch(err){toast(err.message,"error");}
  }

  function fillImportedShipment(){
    const imp=client.pendingImport?.normalized;if(!imp)return;
    const set=(id,value)=>{const el=$("#"+id);if(el&&value!=null&&String(value)!=="")el.value=value;};
    const apply=(prefix,p)=>{
      set(prefix+"Name",p.name);set(prefix+"Document",p.document);set(prefix+"Phone",p.phone);
      set(prefix+"Cep",p.cep);set(prefix+"Address",p.address);set(prefix+"Number",p.number);
      set(prefix+"Neighborhood",p.neighborhood);set(prefix+"Complement",p.complement);
      set(prefix+"City",[p.city,p.state].filter(Boolean).join("/"));
    };
    apply("sender",imp.sender);apply("recipient",imp.recipient);
    if(imp.items?.length){
      $("#contentItems").innerHTML="";
      imp.items.forEach(item=>addContentItem(item));
    }
    if(imp.invoiceNumber){
      document.querySelector('input[name="documentType"][value="invoice"]').checked=true;
      $("#invoiceField").classList.remove("hidden");$("#invoiceNumber").value=imp.invoiceNumber;
    }
    const later=document.querySelector('input[name="firstMileType"][value="LATER"]');
    if(later)later.checked=true;
  }

  async function bulkIssue(ids){
    const shipmentIds=(ids||[...client.selectedOperations]).filter(id=>{
      const item=client.operations.find(x=>x.id===id);
      return item?.kind==="SHIPMENT"&&item.status==="READY_TO_SHIP"&&!item.labelReady;
    });
    if(!shipmentIds.length){toast("Selecione envios pagos que ainda precisam de etiqueta.","error");return;}
    const r=await api("/api/client/orders/bulk-issue",{method:"POST",body:JSON.stringify({orderIds:shipmentIds})});
    toast(r.failed?`${r.issued} etiqueta(s) emitida(s); ${r.failed} com pendência.`:`${r.issued} etiqueta(s) pronta(s).`);
    await loadOperations();
  }

  async function postPdf(path,payload){
    const response=await fetch(path,{
      method:"POST",credentials:"same-origin",
      headers:{"Content-Type":"application/json","x-csrf-token":state.csrfToken},
      body:JSON.stringify(payload)
    });
    if(!response.ok){
      let message="Não foi possível gerar o arquivo.";
      try{message=(await response.json()).error||message;}catch{}
      throw new Error(message);
    }
    return response.blob();
  }

  async function printLabels(ids){
    const labelIds=(ids||[...client.selectedOperations]).filter(id=>{
      const item=client.operations.find(x=>x.id===id);
      return item?.kind==="SHIPMENT"&&item.labelReady;
    });
    if(!labelIds.length){toast("Selecione pedidos com etiqueta disponível.","error");return;}
    try{
      const blob=await postPdf("/api/client/orders/bulk-labels",{orderIds:labelIds});
      const url=URL.createObjectURL(blob);window.open(url,"_blank","noopener");
      setTimeout(()=>URL.revokeObjectURL(url),60000);
    }catch(err){toast(err.message,"error");}
  }

  function openBulkCollection(){
    const selected=[...client.selectedOperations].map(id=>client.operations.find(x=>x.id===id)).filter(Boolean);
    const eligible=selected.filter(x=>x.kind==="SHIPMENT"&&x.status==="READY_TO_SHIP"&&x.labelReady&&!x.collectionId);
    if(!eligible.length){toast("Selecione envios prontos, com etiqueta e ainda sem coleta.","error");return;}
    const first=eligible[0],a=first.sender||{};
    $("#bulkPickupAddress").value=a.address||"";
    $("#bulkPickupNumber").value=a.number||"";
    $("#bulkPickupNeighborhood").value=a.neighborhood||"";
    $("#bulkPickupCep").value=a.cep||"";
    $("#bulkPickupCity").value=a.city||"";
    $("#bulkPickupCount").textContent=eligible.length;
    $("#bulkPickupTotal").textContent=money(eligible.length*Number(state.config?.clientPickupFeePerPackage||5));
    $("#bulkCollectionModal").dataset.orderIds=eligible.map(x=>x.id).join(",");
    $("#bulkCollectionModal").classList.remove("hidden");
  }

  function closeBulkCollection(){
    $("#bulkCollectionModal")?.classList.add("hidden");
  }

  async function confirmBulkCollection(){
    const modal=$("#bulkCollectionModal");
    const orderIds=String(modal.dataset.orderIds||"").split(",").filter(Boolean);
    if(!orderIds.length)return;
    const btn=$("#confirmBulkCollectionBtn");btn.disabled=true;btn.textContent="Solicitando...";
    try{
      const r=await api("/api/client/collections/bulk",{method:"POST",body:JSON.stringify({
        orderIds,
        address:{
          address:$("#bulkPickupAddress").value.trim(),number:$("#bulkPickupNumber").value.trim(),
          neighborhood:$("#bulkPickupNeighborhood").value.trim(),cep:$("#bulkPickupCep").value.trim(),
          city:$("#bulkPickupCity").value.trim()
        },
        scheduledFor:$("#bulkPickupScheduledFor").value||null,
        notes:$("#bulkPickupNotes").value.trim()
      })});
      client.walletBalance=Number(r.balance||client.walletBalance);
      $("#clientTopBalance strong").textContent=money(client.walletBalance);
      toast(r.assignedStore?`Coleta criada e direcionada para ${r.assignedStore.name}.`:"Coleta criada e enviada ao painel da Postal.");
      closeBulkCollection();client.selectedOperations.clear();await loadOperations();await loadClientHome();
    }catch(err){toast(err.message,"error");}
    finally{btn.disabled=false;btn.textContent="Confirmar coleta";}
  }

  async function loadWallet(){
    if(!isClient())return;
    const d=await api("/api/client/wallet");
    client.walletTransactions=d.transactions||[];
    client.walletTopups=d.topups||[];
    client.walletBalance=Number(d.balance||0);
    $("#walletBalanceHero").textContent=money(d.balance);
    $("#clientTopBalance strong").textContent=money(d.balance);
    await previewTopup();
    const paymentsReady=Boolean(state.config?.paymentsOperational);
    $("#walletModeNote").textContent=paymentsReady
      ?"Asaas produção validado. Recargas são confirmadas automaticamente pelo gateway de pagamento."
      :(state.config?.paymentsConfigured
        ?"Recargas temporariamente bloqueadas: a credencial Asaas produção ainda não foi validada."
        :"Pagamento ainda não configurado.");
    const topupSubmit=$("#walletTopupForm button[type='submit']");
    if(topupSubmit){
      topupSubmit.disabled=!paymentsReady;
      topupSubmit.title=paymentsReady?"":"Recarga será liberada após a validação do Asaas produção.";
    }
    const host=$("#walletTransactions");
    host.innerHTML=d.transactions.length?d.transactions.map(t=>`
      <div class="inventory-row">
        <div><span class="addon-type">${escapeHtml(t.type)}</span><strong>${escapeHtml(t.description||"Movimentação")}</strong><small>${new Date(t.createdAt).toLocaleString("pt-BR")}</small></div>
        <div><span>Valor</span><strong class="${Number(t.amount)>=0?"positive-money":"negative-money"}">${money(t.amount)}</strong></div>
        <div><span>Status</span><strong>${escapeHtml(t.status)}</strong></div>
      </div>`).join(""):'<div class="empty-state">Nenhuma movimentação ainda.</div>';
    const topupHost=$("#walletTopups");
    const statuses={PAID:"Confirmado",PENDING:"Aguardando pagamento",FAILED:"Não concluído",CANCELED:"Cancelado",EXPIRED:"Expirado",REFUNDED:"Estornado"};
    topupHost.innerHTML=(d.topups||[]).length?d.topups.map(t=>{
      const checkout=String(t.checkoutUrl||"");
      let safeCheckout="";
      try{
        const url=new URL(checkout);
        if(url.protocol==="https:" && (url.hostname==="asaas.com"||url.hostname.endsWith(".asaas.com")))safeCheckout=url.href;
      }catch{}
      const canPay=String(t.status).toUpperCase()==="PENDING"&&safeCheckout;
      return '<div class="inventory-row"><div><strong>'+escapeHtml(statuses[String(t.status).toUpperCase()]||t.status)+
        '</strong><small>'+new Date(t.createdAt).toLocaleString("pt-BR")+' · '+escapeHtml(t.paymentMethod||"")+
        (t.isSimulation?" · simulação":"")+'</small></div><div><span>Crédito</span><strong>'+money(t.amount)+
        '</strong></div><div><span>Total pago/cobrado</span><strong>'+money(t.totalAmount)+
        '</strong></div>'+(canPay?'<div><a href="'+escapeHtml(safeCheckout)+'" target="_blank" rel="noopener noreferrer">Continuar pagamento</a></div>':"")+
        '</div>';
    }).join(""):'<div class="empty-state">Nenhuma recarga solicitada ainda.</div>';
  }

  function exportWalletCsv(){
    const lines=[
      ["Registro","Data","Descrição","Método","Valor de crédito (R$)","Taxa (R$)","Total cobrado (R$)","Status"],
      ...client.walletTransactions.map(t=>[
        "Movimentação",t.createdAt,t.description||t.type,"",t.amount,"","",t.status
      ]),
      ...client.walletTopups.map(t=>[
        "Recarga",t.createdAt,"Recarga de saldo",t.paymentMethod,t.amount,t.fee,t.totalAmount,t.status
      ])
    ];
    if(lines.length===1)return toast("Ainda não há movimentações para exportar.","error");
    const cell=value=>{
      if(typeof value==="number"&&Number.isFinite(value))return String(value).replace(".",",");
      let str=String(value??"");
      if(/^[\s]*[=+@-]/.test(str))str="'"+str;
      return '"'+str.replace(/"/g,'""')+'"';
    };
    const contents="\uFEFF"+lines.map(row=>row.map(cell).join(";")).join("\r\n");
    const url=URL.createObjectURL(new Blob([contents],{type:"text/csv;charset=utf-8"}));
    const link=document.createElement("a");link.href=url;
    link.download="postal-extrato-recente-"+new Date().toISOString().slice(0,10)+".csv";
    document.body.appendChild(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),5000);
    toast("Extrato recente exportado. Inclui as últimas 100 movimentações e 50 recargas.");
  }

  const addressFields=["name","document","phone","email","cep","number","address","neighborhood","complement","city"];
  function fillShipment(prefix,data){
    for(const field of addressFields){
      const input=$("#"+prefix+field.charAt(0).toUpperCase()+field.slice(1));
      if(input)input.value=String(data?.[field]||"");
    }
  }
  function profileAddress(){
    return Object.fromEntries(["cep","number","address","neighborhood","complement","city"].map(field=>[
      field,$("#profile"+field.charAt(0).toUpperCase()+field.slice(1)).value.trim()
    ]));
  }
  async function loadProfile(){
    if(!isClient())return;
    const [result]=await Promise.all([api("/api/client/profile"),loadSavedAddresses()]);
    const p=result.profile||{};
    client.defaultSender={...p.defaultSender,name:p.name,document:p.document,phone:p.phone,email:p.email};
    $("#profileName").value=p.name||"";
    $("#profileEmail").value=p.email||"";
    $("#profileDocument").value=p.document||"";
    $("#profilePhone").value=p.phone||"";
    $("#profileCompanyName").value=p.companyName||"";
    for(const field of ["cep","number","address","neighborhood","complement","city"]){
      $("#profile"+field.charAt(0).toUpperCase()+field.slice(1)).value=p.defaultSender?.[field]||"";
    }
    renderSavedAddressOptions();
  }
  async function saveProfile(e){
    e.preventDefault();
    const btn=e.currentTarget.querySelector("button[type='submit']");btn.disabled=true;
    try{
      await api("/api/client/profile",{method:"PATCH",body:JSON.stringify({
        phone:$("#profilePhone").value,companyName:$("#profileCompanyName").value,
        defaultSender:profileAddress()
      })});
      toast("Cadastro atualizado. Seus próximos envios podem usar o remetente padrão.");
      await loadProfile();
    }catch(error){toast(error.message,"error");}finally{btn.disabled=false;}
  }
  async function loadSavedAddresses(){
    if(!isClient())return;
    const result=await api("/api/client/addresses");
    client.savedAddresses=result.addresses||[];
    renderSavedAddressOptions();
    renderSavedAddressList();
  }
  function renderSavedAddressOptions(){
    for(const [prefix,kind] of [["Sender","SENDER"],["Recipient","RECIPIENT"]]){
      const select=$("#saved"+prefix+"Select");if(!select)continue;
      select.replaceChildren(new Option("Escolher endereço salvo...",""));
      if(prefix==="Sender"&&client.defaultSender?.cep)select.add(new Option("Meu remetente padrão","DEFAULT"));
      for(const a of client.savedAddresses.filter(item=>item.kind===kind)){
        select.add(new Option(a.label+" · "+(a.address?.city||""),a.id));
      }
    }
  }
  function renderSavedAddressList(){
    const host=$("#clientAddressList");if(!host)return;
    host.innerHTML=client.savedAddresses.length?client.savedAddresses.map(a=>
      '<div class="inventory-row"><div><strong>'+escapeHtml(a.label)+'</strong><small>'+
      escapeHtml(a.kind==="SENDER"?"Remetente":"Destinatário")+' · '+
      escapeHtml([a.address?.name,a.address?.city,a.address?.cep].filter(Boolean).join(" · "))+
      '</small></div><button class="ghost" type="button" data-remove-address="'+escapeHtml(a.id)+'">Excluir</button></div>'
    ).join(""):'<div class="empty-state">Ainda não há endereços salvos.</div>';
    host.querySelectorAll("[data-remove-address]").forEach(button=>button.addEventListener("click",async()=>{
      if(!confirm("Excluir este endereço da agenda?"))return;
      try{
        await api("/api/client/addresses/"+encodeURIComponent(button.dataset.removeAddress),{method:"DELETE"});
        await loadSavedAddresses();toast("Endereço excluído.");
      }catch(error){toast(error.message,"error");}
    }));
  }
  async function saveAddress(e){
    e.preventDefault();
    const form=e.currentTarget,btn=form.querySelector("button[type='submit']");btn.disabled=true;
    try{
      const address=Object.fromEntries(addressFields.map(field=>[
        field,$("#address"+field.charAt(0).toUpperCase()+field.slice(1)).value.trim()
      ]));
      await api("/api/client/addresses",{method:"POST",body:JSON.stringify({
        kind:$("#addressKind").value,label:$("#addressLabel").value.trim(),address
      })});
      form.reset();await loadSavedAddresses();toast("Endereço salvo na agenda.");
    }catch(error){toast(error.message,"error");}finally{btn.disabled=false;}
  }
  function applySavedAddress(prefix){
    const selected=$("#saved"+prefix+"Select")?.value;
    if(!selected)return;
    const data=selected==="DEFAULT"?client.defaultSender:client.savedAddresses.find(a=>a.id===selected)?.address;
    if(!data)return;
    fillShipment(prefix.toLowerCase(),data);
    toast("Dados preenchidos. Confirme antes de emitir a etiqueta.");
  }

  async function previewTopup(){
    if(!isClient())return;
    const amount=Number($("#walletTopupAmount")?.value||0);
    const method=$("#walletTopupMethod")?.value||"PIX";
    if(!(amount>=10)){
      $("#walletPreviewCredit").textContent=money(amount||0);
      $("#walletPreviewFee").textContent="—";
      $("#walletPreviewTotal").textContent="—";
      return;
    }
    try{
      const p=await api("/api/client/wallet/topup-preview",{method:"POST",body:JSON.stringify({amount,paymentMethod:method})});
      $("#walletPreviewCredit").textContent=money(p.credit);
      $("#walletPreviewFee").textContent=money(p.fee);
      $("#walletPreviewTotal").textContent=money(p.total);
    }catch{
      $("#walletPreviewFee").textContent="—";$("#walletPreviewTotal").textContent="—";
    }
  }

  async function topup(e){
    e.preventDefault();
    if(!state.config?.paymentsOperational){
      toast("Recargas reais estão bloqueadas até a validação do Asaas produção.","error");
      return;
    }
    const btn=e.currentTarget.querySelector("button"); btn.disabled=true;
    try{
      const r=await api("/api/client/wallet/topups",{method:"POST",body:JSON.stringify({
        amount:Number($("#walletTopupAmount").value),paymentMethod:$("#walletTopupMethod").value
      })});
      if(r.checkoutUrl){location.href=r.checkoutUrl;return;}
      if(r.balance!=null) toast("Saldo de homologação adicionado.");
      await loadWallet(); await loadClientHome();
    }catch(err){toast(err.message,"error");}
    finally{btn.disabled=false;}
  }

  async function loadConnections(){
    if(!isClient())return;
    const d=await api("/api/client/connections"); client.connections=d.connections||[];
    const connectedPlatforms=new Set(client.connections.map(x=>x.platform));
    $("#platformCards").innerHTML=(d.supported||[]).map(p=>`
      <article class="platform-card">
        <div class="platform-logo">${escapeHtml(p.name.slice(0,2).toUpperCase())}</div>
        <div><strong>${escapeHtml(p.name)}</strong><p>${p.code==="WOOCOMMERCE"?"Importe pedidos pagos e configure o plugin piloto para oferecer Postal Serviços no checkout.":p.code==="LOJA_INTEGRADA"?"Importação de pedidos por personal token. Frete no checkout ainda não disponível.":p.code==="SHOPIFY"&&p.ready?"Importação de pedidos por OAuth. Frete no checkout depende de adaptador, permissões e plano da loja.":p.code==="NUVEMSHOP"&&p.ready?"Importação por OAuth. Frete no checkout depende da aprovação do aplicativo logístico.":p.ready===false?"Aguardando credenciais e aprovação do aplicativo da plataforma.":"Importe pedidos e centralize fretes, etiquetas, coletas e rastreamento na Postal."}</p></div>
        <button class="primary" type="button" data-platform="${escapeHtml(p.code)}" ${connectedPlatforms.has(p.code)||p.ready===false?"disabled":""}>${connectedPlatforms.has(p.code)?"Já adicionada":p.ready===false?"Aguardando configuração":"Adicionar loja"}</button>
      </article>`).join("");
    $("#platformCards [data-platform]").forEach(btn=>btn.addEventListener("click",async()=>{
      const name=prompt("Nome desta loja na Postal (opcional):","Minha loja")||"";
      const platform=btn.dataset.platform;
      const storeUrl=platform==="NUVEMSHOP"?"":prompt(platform==="SHOPIFY"
        ?"Domínio permanente Shopify (ex.: minha-loja.myshopify.com). Não use seu domínio próprio."
        :"Endereço da loja (URL/domínio). Ex.: minhaloja.com.br","");
      if(platform!=="NUVEMSHOP"&&storeUrl===null)return;
      try{
        const r=await api("/api/client/connections",{method:"POST",body:JSON.stringify({platform:btn.dataset.platform,displayName:name,storeUrl})});
        toast(r.message||"Integração criada.");
        if(r.authorizationUrl){
          window.open(r.authorizationUrl,"_blank","noopener");
        }
        if(r.requiresCredential==="PERSONAL_TOKEN" && r.connection?.id){
          const token=prompt("Cole o personal token da Loja Integrada. Ele será criptografado e não ficará visível depois:","");
          if(token){
            try{
              const linked=await api("/api/client/connections/"+encodeURIComponent(r.connection.id)+"/credentials",{
                method:"POST",body:JSON.stringify({personalToken:token.trim()})
              });
              toast(linked.message||"Loja conectada.");
            }catch(err){
              toast(err.message,"error");
            }
          }
        }
        await loadConnections();
      }catch(err){toast(err.message,"error");}
    }));

    const statusLabel=s=>({
      AWAITING_PROVIDER_AUTH:"Aguardando autorização",
      AUTHORIZING:"Validando autorização",
      CONNECTED:"Conectada",
      SYNC_REQUESTED:"Sincronização solicitada",
      SYNCING:"Sincronizando",
      ERROR:"Erro de integração",
      DISCONNECTED:"Desconectada"
    })[s]||s||"—";

    $("#connectionsList").innerHTML=client.connections.length?client.connections.map(x=>`
      <div class="inventory-row connection-row">
        <div><span class="addon-type">${escapeHtml(x.platform)}</span><strong>${escapeHtml(x.displayName||"Loja")}</strong><small>${escapeHtml(x.storeUrl||x.externalStoreId||"")}</small></div>
        <div><span>Status</span><strong>${escapeHtml(statusLabel(x.status))}</strong><small>${x.lastSyncAt?"Última sincronização: "+new Date(x.lastSyncAt).toLocaleString("pt-BR"):"Ainda não sincronizada"}</small></div>
        <div><span>Pedidos</span><strong>${Number(x.importedOrders||0)}</strong><small>${escapeHtml(x.lastError||"")}</small></div>
        <div class="inventory-actions">
          ${x.platform==="WOOCOMMERCE"&&x.status==="CONNECTED"?`<button class="primary" type="button" data-checkout="${escapeHtml(x.id)}">Frete Postal no checkout</button>`:""}
          ${x.authorizationUrl?`<button class="primary" type="button" data-auth="${escapeHtml(x.authorizationUrl)}">Autorizar</button>`:""}
          ${x.platform==="LOJA_INTEGRADA"&&x.status!=="CONNECTED"?`<button class="primary" type="button" data-li-token="${escapeHtml(x.id)}">Configurar token</button>`:""}
          <button class="ghost" type="button" data-sync="${escapeHtml(x.id)}" ${!["CONNECTED","ERROR"].includes(x.status)?"disabled":""}>Sincronizar</button>
          <button class="ghost" type="button" data-delete="${escapeHtml(x.id)}">Desconectar</button>
        </div>
      </div>`).join(""):'<div class="empty-state">Nenhuma loja adicionada ainda.</div>';

    $("#connectionsList [data-auth]").forEach(btn=>btn.addEventListener("click",()=>window.open(btn.dataset.auth,"_blank","noopener")));
    $("#connectionsList [data-checkout]").forEach(btn=>btn.addEventListener("click",async()=>{
      try{
        const endpoint="/api/client/connections/"+encodeURIComponent(btn.dataset.checkout)+"/checkout";
        const status=await api(endpoint);
        const dialog=document.createElement("dialog");
        dialog.className="panel";
        dialog.style.cssText="max-width:620px;width:calc(100% - 32px);max-height:90vh;overflow:auto";
        dialog.innerHTML=`<h3>Postal Serviços no checkout · piloto WooCommerce</h3>
          <p>Instale o plugin na loja, adicione Postal Serviços à zona de entrega e configure a embalagem. Homologue uma compra de teste antes de oferecer aos compradores.</p>
          <p>Somente cotação: não contrata fretes nem debita saldo. A postagem continua sendo confirmada na Postal.</p>
          <p data-checkout-status>${status.enabled?"Chave de cotação habilitada. Isso não confirma a instalação na loja.":"Cotação da loja desabilitada."}</p>
          <p><a href="/downloads/postal-servicos-woocommerce.zip" download>Baixar plugin WooCommerce</a> · <a href="/checkout-postal.html" target="_blank" rel="noopener">Instruções de instalação</a></p>
          <div data-checkout-secrets hidden><label>URL da cotação<input data-checkout-url readonly></label><label>Chave exclusiva da loja (copie agora)<input data-checkout-key readonly autocomplete="off"></label><p>A chave não será exibida novamente. Guarde somente nas configurações do plugin.</p></div>
          <div class="inventory-actions"><button class="primary" type="button" data-generate>Gerar nova chave</button><button class="ghost" type="button" data-disable>Desabilitar</button><button class="ghost" type="button" data-close>Fechar</button></div>`;
        document.body.appendChild(dialog);dialog.showModal();
        dialog.addEventListener("close",()=>{dialog.querySelector("[data-checkout-key]").value="";dialog.remove();},{once:true});
        dialog.querySelector("[data-close]").onclick=()=>dialog.close();
        const action=async enabled=>{
          if(enabled&&!confirm("Gerar uma nova chave revoga a anterior. Continuar?"))return;
          const buttons=dialog.querySelectorAll("button");buttons.forEach(button=>button.disabled=true);
          try{
            const result=await api(endpoint,{method:"POST",body:JSON.stringify({enabled})});
            dialog.querySelector("[data-checkout-status]").textContent=enabled?"Chave habilitada. Instale e teste o plugin na loja.":"Chave desabilitada. A loja não receberá novas cotações.";
            dialog.querySelector("[data-checkout-secrets]").hidden=!enabled;
            dialog.querySelector("[data-checkout-url]").value=result.endpoint||"";
            dialog.querySelector("[data-checkout-key]").value=result.key||"";
          }catch(error){toast(error.message,"error");}finally{buttons.forEach(button=>button.disabled=false);}
        };
        dialog.querySelector("[data-generate]").onclick=()=>action(true);
        dialog.querySelector("[data-disable]").onclick=()=>action(false);
      }catch(error){toast(error.message,"error");}
    }));
    $("#connectionsList [data-li-token]").forEach(btn=>btn.addEventListener("click",async()=>{
      const token=prompt("Cole o personal token da Loja Integrada. Ele será criptografado e não será exibido novamente:","");
      if(!token)return;
      btn.disabled=true;
      try{
        const r=await api("/api/client/connections/"+encodeURIComponent(btn.dataset.liToken)+"/credentials",{
          method:"POST",body:JSON.stringify({personalToken:token.trim()})
        });
        toast(r.message||"Loja Integrada conectada.");
        await loadConnections();
      }catch(err){toast(err.message,"error");}
      finally{btn.disabled=false;}
    }));
    $("#connectionsList [data-sync]").forEach(btn=>btn.addEventListener("click",async()=>{
      try{const r=await api("/api/client/connections/"+encodeURIComponent(btn.dataset.sync)+"/sync",{method:"POST",body:"{}"});toast(r.message||"Sincronização solicitada.");await loadConnections();}
      catch(err){toast(err.message,"error");}
    }));
    $("#connectionsList [data-delete]").forEach(btn=>btn.addEventListener("click",async()=>{
      if(!confirm("Desconectar esta loja da Postal?"))return;
      try{await api("/api/client/connections/"+encodeURIComponent(btn.dataset.delete),{method:"DELETE",body:"{}"});toast("Loja desconectada.");await loadConnections();}
      catch(err){toast(err.message,"error");}
    }));

    $("#ecommerceOrdersList").innerHTML=(d.orders||[]).length?(d.orders||[]).map(o=>`
      <div class="inventory-row"><div><span class="addon-type">${escapeHtml(o.platform)}</span><strong>#${escapeHtml(o.external_order_id)}</strong><small>${escapeHtml(o.connection_name||"")}</small></div>
      <div><span>Cliente</span><strong>${escapeHtml(o.customer_name||"—")}</strong></div><div><span>Status</span><strong>${escapeHtml(o.external_status||o.import_status)}</strong></div></div>`).join("")
      :'<div class="empty-state">Nenhum pedido importado ainda.</div>';
  }

  async function loadPoints(){
    if(!isClient())return;
    const d=await api("/api/client/points"); client.points=d.points||[];
    const sel=$("#clientDropoffStore");
    sel.innerHTML=client.points.length?client.points.map(p=>`<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} · ${escapeHtml(p.address?.city||p.code)}</option>`).join("")
      :'<option value="">Nenhum ponto disponível</option>';
  }

  async function prepareShipment(){
    if(!isClient())return false;
    await Promise.all([loadPoints(),loadWallet()]);
    $("#clientFirstMilePanel").classList.remove("hidden");
    $(".addons-panel")?.classList.add("hidden");
    $("#paymentMethod").value="SALDO";
    $("#paymentMethod").closest("label")?.classList.add("hidden");
    $("#paymentMethodNote").textContent="O envio será debitado do seu Saldo Postal. Você pode gerar a etiqueta agora e solicitar a coleta depois em lote.";
    $("#paymentFee").textContent=money(0);
    $("#paymentAddons").previousElementSibling && ($("#paymentAddons").previousElementSibling.textContent="Primeira milha");
    $("#createShipmentBtn").textContent="Pagar com saldo e gerar envio";
    $("#shipmentLockNote").textContent="Saldo disponível: "+money(client.walletBalance);
    fillImportedShipment();
    const quotedVolumes=Math.max(1,Number(state.selectedOption?.volumeCount || state.currentQuote?.volumes?.length || 1));
    if($("#clientPackageCount")) $("#clientPackageCount").value=String(quotedVolumes);
    refreshFirstMileTotal();
    return true;
  }

  function refreshFirstMileTotal(){
    if(!isClient()||!state.selectedOption)return;
    const count=Math.max(1,Number(state.selectedOption?.volumeCount || state.currentQuote?.volumes?.length || $("#clientPackageCount")?.value || 1));
    if($("#clientPackageCount")) $("#clientPackageCount").value=String(count);
    const type=document.querySelector('input[name="firstMileType"]:checked')?.value||"LATER";
    const fee=type==="LATER"?0:Number(state.config?.clientPickupFeePerPackage||5)*count;
    $("#paymentFreight").textContent=money(state.selectedOption.precoVenda);
    $("#paymentAddons").textContent=money(fee);
    $("#paymentFee").textContent=money(0);
    $("#paymentTotal").textContent=money(Number(state.selectedOption.precoVenda||0)+fee);
    $("#shipPrice").textContent=money(Number(state.selectedOption.precoVenda||0)+fee);
  }

  async function submitShipment(){
    if(!isClient())return false;
    const firstMileType=document.querySelector('input[name="firstMileType"]:checked')?.value||"PICKUP";
    const payload={
      selectionToken:state.selectedOption.selectionToken,
      carrier:state.selectedOption.transportadora,
      sender:partyData("sender"),recipient:partyData("recipient"),items:contentData(),
      invoiceNumber:currentInvoiceNumber(),...fiscalFormDocumentMetadata(),firstMileType,
      packageCount:Math.max(1,Number(state.selectedOption?.volumeCount || state.currentQuote?.volumes?.length || 1)),
      dropoffStoreId:firstMileType==="DROPOFF"?$("#clientDropoffStore").value:null,
      latitude:firstMileType==="PICKUP"?client.pickupCoords?.latitude:null,
      longitude:firstMileType==="PICKUP"?client.pickupCoords?.longitude:null,
      scheduledFor:$("#clientScheduledFor").value||null,collectionNotes:$("#clientCollectionNotes").value.trim(),
      sourceEcommerceOrderId:client.pendingImport?.id||null
    };
    const r=await api("/api/client/orders",{method:"POST",body:JSON.stringify(payload)});
    client.walletBalance=Number(r.balance||client.walletBalance);
    toast(r.order?.isSimulation?"Envio de homologação criado com saldo Sandbox.":"Envio criado com saldo Postal.");
    client.pendingImport=null;
    client.selectedOperations.clear();
    navigate("clientOrders"); return true;
  }

  function renderCollectionCard(x,role){
    const addr=x.address||{};
    const financialVisible=["ADMIN","SUPERVISOR","STORE_OWNER"].includes(role);
    const div=document.createElement("article"); div.className="order-card";
    const customerLine=[
      x.client_name||x.requester_name||"Cliente",
      x.client_phone||x.requester_phone||""
    ].filter(Boolean).join(" · ");
    const addressLine=[
      addr.address||addr.logradouro||"",
      addr.number||"",
      addr.neighborhood||"",
      addr.city||"",
      addr.uf||"",
      addr.cep||""
    ].filter(Boolean).join(" · ");
    const metricHtml=[
      '<div><span>Cliente</span><strong>'+escapeHtml(customerLine||"Cliente")+'</strong></div>',
      financialVisible?'<div><span>Taxa cliente</span><strong>'+money(x.total_fee)+'</strong></div>':"",
      '<div><span>Ponto</span><strong>'+escapeHtml(x.store_name||"Aguardando direção")+'</strong></div>',
      financialVisible?'<div><span>Remuneração prevista do ponto</span><strong>'+money(x.point_compensation)+'</strong></div>':"",
      '<div><span>Solicitado</span><strong>'+new Date(x.requested_at).toLocaleDateString("pt-BR")+'</strong></div>'
    ].filter(Boolean).join("");
    div.innerHTML=
      '<div class="order-top"><div><div class="order-id">#'+escapeHtml(String(x.id).slice(0,8).toUpperCase())+'</div>'+
      '<h3>'+(x.service_type==="PICKUP"?"Coleta no cliente":"Postagem no ponto")+' <span>'+Number(x.package_count)+' pacote(s)</span></h3>'+
      '<p>'+escapeHtml(addressLine)+'</p></div>'+
      '<span class="order-status info">'+escapeHtml(x.status)+'</span></div>'+
      '<div class="order-metrics">'+metricHtml+'</div>'+
      (!x.freight_order_id?'<p class="payment-method-note">Solicitação avulsa — pagamento não vinculado. Sem débito ou remuneração automática.</p>':"")+
      (x.notes?'<div class="payment-method-note">'+escapeHtml(x.notes)+'</div>':"")+
      '<div class="order-actions"></div>';
    const actions=div.querySelector(".order-actions");
    if(["ADMIN","SUPERVISOR"].includes(role)){
      const sel=document.createElement("select"); sel.className="compact-select";
      sel.innerHTML='<option value="">Atribuir ponto...</option>'+client.adminStores.filter(s=>s.active).map(s=>'<option value="'+s.id+'" '+(s.id===x.assigned_store_id?"selected":"")+'>'+escapeHtml(s.name)+'</option>').join("");
      const btn=document.createElement("button");btn.className="primary";btn.textContent="Direcionar";btn.onclick=async()=>{
        if(!sel.value)return; await api("/api/collections/"+x.id,{method:"PATCH",body:JSON.stringify({status:"ASSIGNED",assignedStoreId:sel.value})}); await loadCollections();
      };actions.append(sel,btn);
    }else if(["STORE_OWNER","STORE_CLERK","OPS"].includes(role)){
      const stages=x.service_type==="PICKUP"?["ACCEPTED","EN_ROUTE","COLLECTED"]:["RECEIVED_AT_POINT"];
      stages.filter(s=>s!==x.status&&window.PostalPointRules.canTransition(x.service_type,x.status,s)).forEach(s=>{
        const b=document.createElement("button");
        b.className=s.includes("COLLECTED")||s.includes("RECEIVED")?"primary":"ghost";
        b.textContent=s==="ACCEPTED"?"Aceitar":s==="EN_ROUTE"?"A caminho":s==="COLLECTED"?"Coletado":"Recebido no ponto";
        b.onclick=async()=>{b.disabled=true;try{await api("/api/collections/"+x.id,{method:"PATCH",body:JSON.stringify({status:s})});await loadCollections();}catch(error){toast(error.message,"error");}finally{b.disabled=false;}};
        actions.appendChild(b);
      });
    }
    return div;
  }

  function updatePointCollectionTotal(){
    const qty=Number($("#pointCollectionPackages")?.value);
    const fee=Number(state.config?.clientPickupFeePerPackage);
    const valid=Number.isInteger(qty)&&qty>=1&&qty<=200&&Number.isFinite(fee)&&fee>=0;
    if($("#pointCollectionRate"))$("#pointCollectionRate").textContent=Number.isFinite(fee)?money(fee)+" / pacote":"Indisponível";
    if($("#pointCollectionTotal"))$("#pointCollectionTotal").textContent=valid?money(window.PostalPointRules.collectionPricing(qty,fee,0).totalFee):"—";
    $("#pointCollectionForm button[type=submit]").disabled=!valid;
  }

  async function createPointCollection(event){
    event.preventDefault();
    const form=event.currentTarget;
    const button=form.querySelector('button[type="submit"]');
    const original=button.textContent;
    button.disabled=true;button.textContent="Criando...";
    form.dataset.requestKey ||= crypto.randomUUID();
    try{
      const result=await api("/api/store/collections",{
        method:"POST",
        body:JSON.stringify({
          requestKey:form.dataset.requestKey,
          clientUserId:$("#pointCollectionClient").value||null,
          requesterName:$("#pointCollectionName").value.trim(),
          requesterPhone:$("#pointCollectionPhone").value.trim(),
          requesterDocument:$("#pointCollectionDocument").value.trim(),
          packageCount:Number($("#pointCollectionPackages").value||1),
          scheduledFor:$("#pointCollectionScheduledFor").value?new Date($("#pointCollectionScheduledFor").value).toISOString():null,
          notes:$("#pointCollectionNotes").value.trim(),
          address:{
            address:$("#pointCollectionAddress").value.trim(),
            number:$("#pointCollectionNumber").value.trim(),
            complement:$("#pointCollectionComplement").value.trim(),
            neighborhood:$("#pointCollectionNeighborhood").value.trim(),
            cep:$("#pointCollectionCep").value.trim(),
            city:$("#pointCollectionCity").value.trim(),
            uf:$("#pointCollectionUf").value.trim()
          }
        })
      });
      form.reset();
      delete form.dataset.requestKey;
      $("#pointCollectionClient").value="";
      $("#pointCollectionPackages").value="1";
      updatePointCollectionTotal();
      toast(result.message||"Ordem de coleta criada.");
      await loadCollections();
    }catch(err){
      toast(err.message,"error");
    }finally{
      button.disabled=false;button.textContent=original;
    }
  }

  async function loadCollections(){
    const role=state.user?.role; if(!role)return;
    $("#pickupSettingsCard")?.classList.toggle("hidden",role!=="STORE_OWNER");
    $("#pointCollectionCreateCard")?.classList.toggle("hidden",!["STORE_OWNER","STORE_CLERK"].includes(role));
    if(["STORE_OWNER","STORE_CLERK"].includes(role)){updatePointCollectionTotal();await loadPointClients();}
    if(role==="STORE_OWNER"){
      $("#pickupEarningRule").textContent="A remuneração prevista é "+money(state.config?.pointPickupEarningPerPackage)+" por pacote, conforme pagamento e conclusão. Coletas avulsas sem pagamento vinculado não geram ganho automático.";
      const s=await api("/api/store/pickup-settings");
      $("#pickupEnabled").checked=Boolean(s.enabled);$("#pickupRadius").value=s.radiusKm||10;
      $("#pickupLatitude").value=s.latitude??"";$("#pickupLongitude").value=s.longitude??"";
    }
    let d;
    if(role==="CLIENT") d=await api("/api/client/collections");
    else if(["ADMIN","SUPERVISOR"].includes(role)){
      const [cols,stores]=await Promise.all([api("/api/admin/collections"),api("/api/admin/stores")]);
      d=cols;client.adminStores=stores.stores||[];
    }else d=await api("/api/store/collections");
    client.collections=d.collections||[];
    $("#collectionsSubtitle").textContent=
      role==="CLIENT"
        ?"Acompanhe a coleta no seu endereço ou a postagem no ponto escolhido."
        :(["ADMIN","SUPERVISOR"].includes(role)
          ?"Direcione e acompanhe coletas de toda a rede Postal."
          :"Crie ordens de coleta para clientes e acompanhe o motorista até a retirada.");
    const host=$("#collectionsList");host.innerHTML="";
    if(!client.collections.length){host.innerHTML='<div class="empty-state">Nenhuma coleta registrada.</div>';return;}
    client.collections.forEach(x=>host.appendChild(renderCollectionCard(x,role)));
  }

  function populateCollectionClient(customer){
    const saved=customer?.default_sender||{};
    const values={Name:customer?.name||saved.name||"",Phone:customer?.phone||saved.phone||"",Document:customer?.document||saved.document||"",Address:saved.address||"",Number:saved.number||"",Complement:saved.complement||"",Neighborhood:saved.neighborhood||"",Cep:saved.cep||"",City:saved.city||""};
    for(const [field,value] of Object.entries(values))$("#pointCollection"+field).value=value;
  }

  async function openPointCollection(customer=null,fromQuote=false){
    if(!["STORE_OWNER","STORE_CLERK"].includes(state.user?.role))return;
    if(customer)populateCollectionClient(customer);
    else if(fromQuote){
      const sender=partyData("sender");
      populateCollectionClient({name:sender.name,phone:sender.phone,document:sender.document,default_sender:{...sender,cep:$("#cepOrigem").value||sender.cep}});
      $("#pointCollectionPackages").value=quoteVolumePayloads().length;
    }
    navigate("collections");
    // Refresh failure does not discard the manually entered collection.
    await loadPointClients();
    $("#pointCollectionClient").value=customer?.id||"";
    updatePointCollectionTotal();
    $("#pointCollectionCreateCard").scrollIntoView({behavior:"smooth",block:"start"});
    $("#pointCollectionName").focus({preventScroll:true});
  }

  function renderPointClients(){
    const host=$("#pointClientsList");if(!host)return;
    const query=String($("#pointClientsSearch").value||"").trim().toLowerCase();
    host.replaceChildren();
    const rows=client.pointClients.filter(c=>(c.name+" "+c.email).toLowerCase().includes(query));
    if(!rows.length){host.textContent="Nenhum cliente encontrado neste ponto.";return;}
    for(const customer of rows){
      const card=document.createElement("article");card.className="point-client-card";
      const title=document.createElement("strong");title.textContent=customer.name;
      const contact=document.createElement("small");contact.textContent=[customer.email,customer.phone].filter(Boolean).join(" · ");
      const actions=document.createElement("div");actions.className="order-actions";
      const collection=document.createElement("button");collection.type="button";collection.className="ghost";collection.textContent="Criar coleta";collection.onclick=()=>openPointCollection(customer);
      const quote=document.createElement("button");quote.type="button";quote.className="primary";quote.textContent="Usar como remetente";
      quote.onclick=()=>{
        const sender={...(customer.default_sender||{}),name:customer.name,email:customer.email,document:customer.document,phone:customer.phone};
        for(const [key,value] of Object.entries(sender)){
          const field=$("#sender"+key.charAt(0).toUpperCase()+key.slice(1));if(field)field.value=value||"";
        }
        if(sender.cep)$("#cepOrigem").value=maskCep(sender.cep);
        state.currentQuote=null;state.selectedOption=null;
        resetImportedFiscalDocument();
        $("#resultsWrap").classList.add("hidden");$("#selectionSummary").classList.add("hidden");
        navigate("quote");toast("Remetente preenchido. Confira o endereço, peso e medidas e calcule o frete.");
      };
      actions.append(quote,collection);card.append(title,contact,actions);host.appendChild(card);
    }
  }

  async function loadPointClients(){
    if(!["STORE_OWNER","STORE_CLERK"].includes(state.user?.role))return;
    try{
      const result=await api("/api/store/clients");client.pointClients=result.clients||[];
      renderPointClients();
      const select=$("#pointCollectionClient"),selected=select.value;
      select.replaceChildren(new Option("Informar cliente manualmente",""));
      client.pointClients.forEach(c=>select.add(new Option(c.name+" · "+c.email,c.id)));
      select.value=selected;
    }catch(error){client.pointClients=[];renderPointClients();$("#pointCollectionClient").replaceChildren(new Option("Informar cliente manualmente",""));toast(error.message,"error");}
  }

  async function loadReferrals(){
    if(!isPoint()||!["STORE_OWNER","STORE_CLERK"].includes(state.user.role))return;
    const d=await api("/api/store/referral");
    $("#referralEarningRule").textContent="A indicação prevê "+money(d.earningPerShipment)+" por envio emitido do cliente vinculado. Cadastro não gera comissão; homologação permanece simulada.";
    $("#refClients").textContent=d.stats.referredClients;$("#refShipments").textContent=d.stats.referredShipments;
    $("#refEarnings").textContent=money(d.stats.referralEarnings);
    $("#refLogisticsEarnings").textContent=money(Number(d.stats.pickupEarnings||0)+Number(d.stats.dropoffEarnings||0)+Number(d.stats.deliveryEarnings||0));
    $("#referralLink").value=d.link;
    $("#referredClientsList").innerHTML=d.clients.length?d.clients.map(x=>`
      <div class="inventory-row"><div><strong>${escapeHtml(x.name)}</strong><small>${escapeHtml(x.email)}</small></div>
      <div><span>Envios</span><strong>${Number(x.shipments||0)}</strong></div><div><span>Desde</span><strong>${new Date(x.created_at).toLocaleDateString("pt-BR")}</strong></div></div>`).join("")
      :'<div class="empty-state">Nenhum cliente indicado ainda.</div>';
  }

  function renderSpreadsheetBulk(){
    const rows=client.bulkRows||[],container=$("#clientBulkSpreadsheetReview"),host=$("#clientBulkSpreadsheetRows");
    if(!container||!host)return;
    container.classList.toggle("hidden",!rows.length);
    if(!rows.length)return;
    const valid=rows.filter(r=>!r.errors.length);
    const ready=rows.filter(r=>r.options?.length&&r.phase!=="ISSUED");
    const issued=rows.filter(r=>r.phase==="ISSUED");
    $("#clientBulkSpreadsheetFile").disabled=client.bulkBusy;
    const total=ready.reduce((sum,r)=>sum+Number(r.options[r.selectedIndex||0]?.precoVenda||0),0);
    const hub=ready.reduce((sum,r)=>sum+Number(r.options[r.selectedIndex||0]?.hubTransferTotal||0),0);
    $("#clientBulkSpreadsheetSummary").textContent=
      rows.length+" pedidos · "+valid.length+" válido(s) · "+issued.length+" emitido(s) · "+
      ready.length+" pronto(s) para contratar · Total "+money(total)+
      (hub>0?" (transferências aos hubs: "+money(hub)+")":"");
    $("#clientBulkSpreadsheetQuoteBtn").disabled=client.bulkBusy||!valid.some(r=>r.phase!=="ISSUED");
    $("#clientBulkSpreadsheetIssueBtn").disabled=client.bulkBusy||!ready.length;
    host.innerHTML="";
    rows.forEach((row,index)=>{
      const quote=row.options?.[row.selectedIndex||0];
      const stateLabel=row.phase==="ISSUED"?(row.labelReady?"Etiqueta disponível":"Pedido registrado · etiqueta pendente"):
        row.phase==="QUOTING"?"Consultando...":
        row.errors.length?row.errors.join("; "):
        row.phase==="ERROR"?(row.quoteError||"Falha ao cotar"):
        quote?"Pronto para contratar":"Aguardando cotação";
      const tr=document.createElement("tr");
      tr.innerHTML="<td><strong>"+escapeHtml(row.ref||"Linha "+row.line)+"</strong><small>Linha "+Number(row.line)+"</small></td>"+
        "<td><strong>"+escapeHtml(row.sender?.name||"")+" → "+escapeHtml(row.recipient?.name||"")+"</strong>"+
        "<small>"+escapeHtml(row.sender?.cep||"")+" → "+escapeHtml(row.recipient?.cep||"")+"</small></td>"+
        "<td>"+Number(row.count||0)+"</td>"+
        "<td><div class='bulk-service-cell'></div></td>"+
        "<td><strong>"+(quote?money(quote.precoVenda):"—")+"</strong>"+
        (quote?.hubTransferApplied?"<small>Hub: "+money(quote.hubTransferTotal)+"</small>":"")+"</td>"+
        "<td><span class='bulk-row-state'>"+escapeHtml(stateLabel)+"</span></td>";
      const service=tr.querySelector(".bulk-service-cell");
      if(row.options?.length && row.phase!=="ISSUED"){
        const select=document.createElement("select");
        select.setAttribute("aria-label","Escolha a transportadora do pedido "+row.ref);
        row.options.forEach((opt,j)=>{
          const o=document.createElement("option");
          o.value=String(j);o.textContent=(opt.transportadora||"Transportadora")+" — "+(opt.produto||"Serviço")+
            " · "+money(opt.precoVenda)+" · "+(opt.prazoEntrega||"—")+" d";
          select.appendChild(o);
        });
        select.value=String(row.selectedIndex||0);
        select.addEventListener("change",()=>{
          row.selectedIndex=Number(select.value);renderSpreadsheetBulk();
        });
        service.appendChild(select);
      }else{
        service.textContent=row.phase==="ISSUED"?(quote?.transportadora||"Enviado"):"—";
      }
      if(row.phase==="ISSUED" && row.issuedOrderId){
        const badge=document.createElement("small");badge.textContent="Pedido "+row.issuedOrderId.slice(0,8).toUpperCase();
        tr.lastChild.appendChild(badge);
      }
      host.appendChild(tr);
    });
  }

  async function importSpreadsheet(file){
    if(!file||client.bulkBusy)return;
    if(file.size>900000){toast("Planilha acima de 900 KB. Divida os pedidos em outros lotes.","error");return;}
    if(!/\.(xlsx|csv)$/i.test(file.name)){toast("Envie um arquivo .xlsx ou .csv.","error");return;}
    const progress=$("#clientBulkSpreadsheetProgress");
    client.bulkBusy=true;client.bulkRows=[];
    $("#clientBulkSpreadsheetReview").classList.remove("hidden");
    $("#clientBulkSpreadsheetRows").innerHTML="";
    progress.textContent="Lendo e validando a planilha...";
    try{
      const buffer=new Uint8Array(await file.arrayBuffer());let encoded="";
      for(let i=0;i<buffer.length;i+=16384){
        encoded+=String.fromCharCode(...buffer.subarray(i,i+16384));
      }
      const response=await api("/api/client/bulk/parse",{
        method:"POST",body:JSON.stringify({name:file.name,contentBase64:btoa(encoded)})
      });
      client.bulkRows=(response.rows||[]).map(row=>({
        ...row,options:[],selectedIndex:0,phase:row.errors.length?"INVALID":"NEW",
        quoteError:"",issuedOrderId:null
      }));
      progress.textContent=response.invalid
        ?response.invalid+" linha(s) com erro. Corrija no Excel e importe novamente. Os pedidos válidos podem ser cotados."
        :"Planilha validada. Calcule os fretes e escolha a transportadora de cada envio.";
      toast(response.valid+" pedido(s) válido(s) importados.");
    }catch(error){
      client.bulkRows=[];progress.textContent=error.message;
      toast(error.message,"error");
    }finally{
      client.bulkBusy=false;renderSpreadsheetBulk();
    }
  }

  async function quoteSpreadsheetBulk(){
    if(client.bulkBusy)return;
    const rows=client.bulkRows.filter(r=>!r.errors.length&&r.phase!=="ISSUED");
    if(!rows.length){toast("Não há pedidos válidos para cotar.","error");return;}
    client.bulkBusy=true;renderSpreadsheetBulk();
    let cursor=0,done=0;
    const progress=$("#clientBulkSpreadsheetProgress");
    const worker=async()=>{
      while(cursor<rows.length){
        const row=rows[cursor++];
        row.phase="QUOTING";
        try{
          const cents=Math.round(Number(row.declaredValue||0)*100);
          const perVol=Math.floor(cents/row.count),remainder=cents%row.count;
          const volumes=Array.from({length:row.count},(_,i)=>({
            peso:row.weight,comprimento:row.length,largura:row.width,altura:row.height,
            vlDeclarado:(perVol+(i<remainder?1:0))/100
          }));
          const quote=await api("/api/cotacao",{
            method:"POST",body:JSON.stringify({
              cepOrigem:row.sender.cep,cepDestino:row.recipient.cep,volumes
            })
          });
          row.options=quote.options||[];
          row.selectedIndex=0;
          row.phase=row.options.length?"READY":"ERROR";
          if(!row.options.length)row.quoteError="Nenhum serviço disponível";
        }catch(error){
          row.options=[];row.phase="ERROR";row.quoteError=error.message;
        }finally{
          done++;progress.textContent="Cotando "+done+" de "+rows.length+" pedidos...";
          renderSpreadsheetBulk();
        }
      }
    };
    await Promise.all([worker(),worker()]);
    client.bulkBusy=false;
    const success=rows.filter(r=>r.phase==="READY").length;
    progress.textContent=success+" cotação(ões) pronta(s). Revise as transportadoras, preços, prazos e transferências antes de confirmar.";
    renderSpreadsheetBulk();
  }

  async function issueSpreadsheetBulk(){
    if(client.bulkBusy)return;
    const rows=client.bulkRows.filter(r=>r.options?.length&&r.phase!=="ISSUED");
    if(!rows.length){toast("Calcule as cotações antes de emitir.","error");return;}
    const total=rows.reduce((sum,r)=>sum+Number(r.options[r.selectedIndex||0].precoVenda||0),0);
    let balance=Number(client.walletBalance||0);
    try{const wallet=await api("/api/client/wallet");balance=Number(wallet.balance||0);}
    catch(error){toast("Não foi possível conferir o saldo. "+error.message,"error");return;}
    if(balance+0.001<total){toast("Saldo insuficiente. Necessário "+money(total)+"; disponível "+money(balance)+".","error");return;}
    if(!window.confirm("Confirmar "+rows.length+" postagem(ns) no valor total de "+money(total)+
      "? O Saldo Postal será debitado por pedido emitido e os já emitidos não serão duplicados."))return;
    client.bulkBusy=true;renderSpreadsheetBulk();
    let issued=0,failed=0;const progress=$("#clientBulkSpreadsheetProgress");
    for(const row of rows){
      const option=row.options[row.selectedIndex||0];
      if(!option)continue;
      try{
        const type=row.documentType;
        const response=await api("/api/client/orders",{
          method:"POST",body:JSON.stringify({
            selectionToken:option.selectionToken,carrier:option.transportadora,
            sender:row.sender,recipient:row.recipient,items:row.items,
            invoiceNumber:type==="DECLARACAO"?"":row.documentKey,
            fiscalDocumentType:type==="DECLARACAO"?"":type,
            fiscalDocumentKey:type==="DECLARACAO"?"":row.documentKey,
            firstMileType:"LATER",packageCount:row.count,
            bulkRowKey:row.bulkRowKey
          })
        });
        if(response.order?.paymentStatus==="REFUNDED" || response.order?.status==="CLIENT_ORDER_ERROR"){
          throw Error("Pedido anterior estornado; requer revisão na Central de Pedidos.");
        }
        row.phase="ISSUED";row.issuedOrderId=response.order?.id||null;
        row.labelReady=["LABEL_AVAILABLE","LABEL_AVAILABLE_SIMULATED"].includes(response.order?.status);
        issued++;
      }catch(error){
        row.phase="ERROR";row.quoteError=error.message;failed++;
        if(/saldo insuficiente/i.test(error.message))break;
      }
      progress.textContent="Processados: "+(issued+failed)+" de "+rows.length+" · "+issued+" emitido(s).";
      renderSpreadsheetBulk();
    }
    client.bulkBusy=false;
    progress.textContent=issued+" pedido(s) registrado(s), "+failed+" falha(s). "+
      "Consulte a Central de Pedidos para imprimir etiquetas liberadas e acompanhar as pendentes.";
    renderSpreadsheetBulk();
    await loadOperations();await loadClientHome();
  }

  function bind(){
    initRegistration();
    $("#walletTopupForm")?.addEventListener("submit",topup);
    $("#walletTopupAmount")?.addEventListener("input",previewTopup);
    $("#walletTopupMethod")?.addEventListener("change",previewTopup);
    $("#walletRefreshBtn")?.addEventListener("click",()=>loadWallet().catch(error=>toast(error.message,"error")));
    $("#walletExportBtn")?.addEventListener("click",exportWalletCsv);
    $("#clientProfileForm")?.addEventListener("submit",saveProfile);
    $("#clientAddressForm")?.addEventListener("submit",saveAddress);
    $("#savedSenderSelect")?.addEventListener("change",()=>applySavedAddress("Sender"));
    $("#savedRecipientSelect")?.addEventListener("change",()=>applySavedAddress("Recipient"));
    $("#clientOpsRefreshBtn")?.addEventListener("click",loadOperations);
    $("#clientOpsExportBtn")?.addEventListener("click",exportOperations);
    $("#clientBulkSpreadsheetFile")?.addEventListener("change",async e=>{
      const file=e.target.files?.[0];await importSpreadsheet(file);e.target.value="";
    });
    $("#clientBulkSpreadsheetQuoteBtn")?.addEventListener("click",quoteSpreadsheetBulk);
    $("#clientBulkSpreadsheetIssueBtn")?.addEventListener("click",issueSpreadsheetBulk);
    $("#clientOpsSearch")?.addEventListener("input",renderOperations);
    $("#clientOpsSourceFilter")?.addEventListener("change",renderOperations);
    $$(".client-status-tab").forEach(btn=>btn.addEventListener("click",()=>{
      client.opsStatus=btn.dataset.opsStatus||"";
      $$(".client-status-tab").forEach(x=>x.classList.toggle("active",x===btn));
      renderOperations();
    }));
    $("#clientOpsSelectAll")?.addEventListener("change",e=>{
      visibleOperations().forEach(item=>{
        if(e.target.checked)client.selectedOperations.add(item.id);else client.selectedOperations.delete(item.id);
      });
      renderOperations();
    });
    $("#bulkIssueLabelsBtn")?.addEventListener("click",()=>bulkIssue());
    $("#bulkPrintLabelsBtn")?.addEventListener("click",()=>printLabels());
    $("#bulkPickupBtn")?.addEventListener("click",openBulkCollection);
    $("#closeBulkCollectionBtn")?.addEventListener("click",closeBulkCollection);
    $("#cancelBulkCollectionBtn")?.addEventListener("click",closeBulkCollection);
    $("#confirmBulkCollectionBtn")?.addEventListener("click",confirmBulkCollection);
    $("#bulkCollectionModal")?.addEventListener("click",e=>{if(e.target.id==="bulkCollectionModal")closeBulkCollection();});
    $("#refreshCollectionsBtn")?.addEventListener("click",loadCollections);
    $("#pointCollectionForm")?.addEventListener("submit",createPointCollection);
    $("#pointCollectionPackages")?.addEventListener("input",updatePointCollectionTotal);
    $("#pickupSettingsForm")?.addEventListener("submit",async e=>{
      e.preventDefault();
      try{await api("/api/store/pickup-settings",{method:"PATCH",body:JSON.stringify({
        enabled:$("#pickupEnabled").checked,radiusKm:Number($("#pickupRadius").value||10),
        latitude:$("#pickupLatitude").value||null,longitude:$("#pickupLongitude").value||null
      })});toast("Disponibilidade de coletas atualizada.");}catch(err){toast(err.message,"error");}
    });
    $$('input[name="firstMileType"]').forEach(r=>r.addEventListener("change",()=>{
      const type=document.querySelector('input[name="firstMileType"]:checked')?.value;
      $("#clientDropoffField").classList.toggle("hidden",type!=="DROPOFF");refreshFirstMileTotal();
    }));
    $("#clientPackageCount")?.addEventListener("input",refreshFirstMileTotal);
    $("#clientGeoBtn")?.addEventListener("click",()=>{
      const status=$("#clientGeoStatus");
      if(!navigator.geolocation){status.textContent="Localização não disponível neste navegador.";return;}
      status.textContent="Obtendo localização...";
      navigator.geolocation.getCurrentPosition(pos=>{
        client.pickupCoords={latitude:pos.coords.latitude,longitude:pos.coords.longitude};
        status.textContent="Localização confirmada para roteamento da coleta.";
        toast("Localização vinculada à solicitação de coleta.");
      },()=>{
        client.pickupCoords=null;
        status.textContent="Não foi possível obter a localização. Usaremos CEP e cidade para direcionar.";
      },{enableHighAccuracy:true,timeout:10000,maximumAge:60000});
    });
    $("#copyReferralLinkBtn")?.addEventListener("click",async()=>{await navigator.clipboard.writeText($("#referralLink").value);toast("Link copiado.");});
    $("#referredClientForm")?.addEventListener("submit",async e=>{
      e.preventDefault();
      const form=e.currentTarget,button=form.querySelector('button[type="submit"]');button.disabled=true;
      const result=$("#pointClientRegistrationResult");result.textContent="";result.classList.add("hidden");
      try{
        const response=await api("/api/store/clients",{method:"POST",body:JSON.stringify({
          name:$("#referredClientName").value.trim(),email:$("#referredClientEmail").value.trim(),
          phone:$("#referredClientPhone").value,document:$("#referredClientDocument").value,
          password:$("#referredClientPassword").value||undefined,
          defaultSender:Object.fromEntries(["Cep","Address","Number","Neighborhood","Complement","City"].map(field=>[field.charAt(0).toLowerCase()+field.slice(1),$("#pointClient"+field).value.trim()]))
        })});
        form.reset();
        result.textContent=response.message+(response.temporaryPassword?" Senha inicial: "+response.temporaryPassword+". Entregue ao cliente com segurança.":"");
        result.classList.remove("hidden");await loadPointClients();
      }catch(error){toast(error.message,"error");}finally{button.disabled=false;}
    });
    $("#refreshPointClientsBtn")?.addEventListener("click",loadPointClients);
    $("#pointClientsSearch")?.addEventListener("input",renderPointClients);
    $("#pointCollectionClient")?.addEventListener("change",event=>{
      const customer=client.pointClients.find(c=>c.id===event.target.value);if(customer)populateCollectionClient(customer);
    });
    $("#collectionFromQuoteBtn")?.addEventListener("click",()=>openPointCollection(null,true));

  }

  window.PostalClient={
    bind,onShowApp,loadPointClients,loadClientHome,loadOperations,loadWallet,loadProfile,loadConnections,loadCollections,loadReferrals,
    prepareShipment,submitShipment,refreshFirstMileTotal
  };
  bind();
})();
