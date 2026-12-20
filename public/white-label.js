"use strict";
const $=selector=>document.querySelector(selector);
const $$=selector=>[...document.querySelectorAll(selector)];
const code=decodeURIComponent(location.pathname.split("/").filter(Boolean).at(-1)||"").toUpperCase();
const state={csrf:"",account:null,brand:null,routes:[],points:[],clients:[],collections:[],collectionRequestKey:null,finance:null};
const money=value=>new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(Number(value||0));
const esc=value=>String(value??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
const digit=value=>String(value||"").replace(/\D/g,"");
const cep=value=>digit(value).replace(/^(\d{5})(\d{1,3})$/,"$1-$2");
function errorText(message){
  if(!message){$("#errorPanel").classList.add("hidden");$("#errorPanel").textContent="";return;}
  $("#errorPanel").classList.remove("hidden");
  $("#errorPanel").textContent=message;
  $("#errorPanel").scrollIntoView({behavior:"smooth",block:"nearest"});
}
async function api(url,options={}){
  const response=await fetch(url,{
    ...options,
    credentials:"same-origin",
    headers:{"content-type":"application/json",
      ...(state.csrf&&["POST","PATCH","PUT","DELETE"].includes(options.method) ? {"x-csrf-token":state.csrf}:{}),
      ...options.headers}
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||"Não foi possível concluir a operação.");
  return data;
}
function applyBrand(brand){
  state.brand=brand;
  $("#wlOperationalStatus").textContent=brand.postingPix?"PIX, cartão e dinheiro":brand.operationalEnabled?"Operação liberada · financeiro bloqueado":"Configuração e cotações · operação pendente";
  $$("#wlCollectionForm button[type=submit]").forEach(button=>button.disabled=!brand.operationalEnabled);
  if($("#wlQuoteCollectionShortcut"))$("#wlQuoteCollectionShortcut").disabled=!brand.operationalEnabled;
  document.title=(brand.name||"Transportadora")+" · White Label";
  $("#brandTitle").textContent=brand.name;
  $("#loginBrandTitle").textContent=brand.name;
  $("#headerBrandTitle").textContent=String(brand.name||"WHITE LABEL").toUpperCase();
  document.documentElement.style.setProperty("--brand",brand.primary||"#d7083b");
  document.documentElement.style.setProperty("--brand-dark",brand.secondary||"#222638");
  const rgb=(brand.primary||"#d7083b").match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if(rgb){
    const channels=rgb.slice(1).map(x=>parseInt(x,16)/255);
    const linear=channels.map(x=>x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4);
    const luminance=0.2126*linear[0]+0.7152*linear[1]+0.0722*linear[2];
    document.documentElement.style.setProperty("--on-brand",luminance>0.20?"#20232d":"#ffffff");
  }
  for(const [imgId,iconId] of [["brandLogo","brandIcon"],["loginBrandLogo","loginBrandIcon"]]){
    const img=$("#"+imgId),icon=$("#"+iconId);
    const hasLogo=Boolean(brand.logoUrl&&/^https:\/\/[^\s]+$/i.test(brand.logoUrl));
    img.classList.toggle("hidden",!hasLogo);
    icon.classList.toggle("hidden",hasLogo);
    if(hasLogo){
      img.src=brand.logoUrl;
      img.onerror=()=>{img.classList.add("hidden");icon.classList.remove("hidden");};
    } else img.removeAttribute("src");
  }
  $("#brandNameInput").value=brand.name||"";
  $("#brandLogoInput").value=brand.logoUrl||"";
  $("#brandPrimaryInput").value=brand.primary||"#d7083b";
  $("#brandSecondaryInput").value=brand.secondary||"#222638";
  $("#brandPreview").innerHTML='<div class="big-brand"><strong>'+esc(brand.name)+'</strong><span>'+esc(brand.baseCity)+' / '+esc(brand.baseState)+'</span></div><div><small>Cor principal</small><span class="swatch" style="background:'+esc(brand.primary)+'"></span><code>'+esc(brand.primary)+'</code></div><div><small>Cor secundária</small><span class="swatch" style="background:'+esc(brand.secondary)+'"></span><code>'+esc(brand.secondary)+'</code></div>';
}
$("#brandForm").addEventListener("submit",async event=>{
  event.preventDefault();errorText("");
  const button=event.currentTarget.querySelector("button");button.disabled=true;
  try {
    const result=await api("/api/wl/brand",{method:"PATCH",body:JSON.stringify({
      name:$("#brandNameInput").value,
      logoUrl:$("#brandLogoInput").value,
      primary:$("#brandPrimaryInput").value,
      secondary:$("#brandSecondaryInput").value
    })});
    applyBrand(result.brand);
  }catch(error){errorText(error.message);}finally{button.disabled=false;}
});
async function loadBrand(){
  const response=await api("/api/wl/public/"+encodeURIComponent(code));
  applyBrand(response.brand);
}
function displayFinance(finance){
  state.finance=finance;
  const master=state.account?.role==="WL_MASTER";
  const pending=finance?.externalVerified&&!state.brand.postingPix;
  $("#wlWalletProof").classList.toggle("hidden",!(master&&state.brand.operationalEnabled&&
    finance?.walletConfigured&&!state.brand.postingPix&&!pending&&!state.account.mustChangePassword));
  $("#walletStatus").textContent=finance?.paymentsEnabled?"Pagamentos liberados com split automático.":
    pending?"Titularidade validada. Aguardando a liberação do MASTER Postal.":
    !finance?.walletConfigured?"Solicite ao MASTER Postal o cadastro do Wallet ID.":finance.reason||"Aguardando conferência da carteira.";
  if(state.brand.operationalEnabled&&!finance?.paymentsEnabled)
    $("#wlOperationalStatus").textContent=pending?"Carteira validada · aguardando liberação":
      state.brand.postingPix?"Pagamentos indisponíveis":"Operação liberada · financeiro bloqueado";
}
$("#wlCheckAccount").onclick=async event=>{
  const button=event.currentTarget,input=$("#wlReadKey"),message=$("#wlProofResult");
  if(!input.value.trim())return message.textContent="Informe a chave temporária.";
  if(location.protocol!=="https:")return message.textContent="A validação exige conexão HTTPS.";
  button.disabled=true;
  message.textContent="Consultando o Asaas…";
  try{
    const pending=api("/api/wl/verify-wallet",{method:"POST",body:JSON.stringify({key:input.value.trim()})});
    input.value="";
    const result=await pending;
    if(result.verified!==true)throw new Error("O Asaas não confirmou a titularidade.");
    message.textContent=result.message;
    displayFinance({...state.finance,externalVerified:true});
  }catch(error){message.textContent=error.message+" Revogue a chave temporária no Asaas.";}
  finally{input.value="";button.disabled=false;}
};
function showAuth(account,csrf,finance){
  state.account=account;state.csrf=csrf||"";state.finance=finance||null;
  $("#loginShell").classList.add("hidden");
  $("#dashboard").classList.remove("hidden");
  $("#logoutBtn").classList.remove("hidden");
  $("#sidebarEmail").textContent=account.email||"—";
  $("#sidebarRole").textContent=account.role==="WL_MASTER"?"MASTER da transportadora":"Operador do ponto";
  $("#wlCustomerPortalLink").href="/wl/"+encodeURIComponent(code)+"/cliente";
  $("#roleTag").textContent=account.role==="WL_MASTER"?"M":"O";
  $("#roleTag").title=account.role==="WL_MASTER"?"MASTER da transportadora":"Operador";
  $$(".master-only").forEach(element=>element.classList.toggle("hidden",account.role!=="WL_MASTER"));
  $("#passwordPanel").classList.toggle("hidden",!account.mustChangePassword);
  $("#wlOperatorCollectionPoint").classList.toggle("hidden",account.role==="WL_MASTER");
  displayFinance(finance);
  activate(/[?&]payment=(success|cancel|expired)(&|$)/.test(location.search)?"fretes":account.role==="WL_OPERATOR"?"quotes":"overview");
  loadRoutes();
  loadPoints().then(()=>{if(account.role==="WL_MASTER")loadUsers();loadCollections();loadClients();});
}
function activate(name){
  if(name!=="finance")$("#wlReadKey").value="";
  if(state.account?.role!=="WL_MASTER"&&!["quotes","fretes","collections","clients"].includes(name))return;
  state.screen=name;
  $("#wlWelcome").classList.toggle("hidden",name!=="overview");
  clearTimeout(state.freightTimer);
  if(name==="fretes")void loadPostings();

  const titles={overview:"Dashboard",points:"Unidades e Pontos",collections:"Coletas",clients:"Clientes",cash:"Meu Caixa",inventory:"Produtos & Estoque",referrals:"Indique & Ganhe",network:"Rede Integrada",tariffs:"Rotas e Preços",
    quotes:"Simular Frete",fretes:"Meus Fretes",users:"Usuários do ponto",brand:"Minha Marca",finance:"Recebimentos Asaas"};
  $$(".tab").forEach(btn=>{
    const active=btn.dataset.tab===name;
    btn.classList.toggle("active",active);
    if(active)btn.setAttribute("aria-current","page");
    else btn.removeAttribute("aria-current");
  });
  $$(".tab-panel").forEach(panel=>panel.classList.toggle("hidden",panel.dataset.panel!==name));
  $("#wlPageTitle").textContent=name==="quotes"&&!$("#postingEditor").classList.contains("hidden")?"Nova postagem":titles[name]||"Dashboard";
  if(name==="collections"&&state.account)void loadCollections();
  if(name==="network"&&state.account?.role==="WL_MASTER"){
    const root=$("#wlNetworkRoot");
    if(window.InterlineNetwork){
      if(!state.networkPanel)state.networkPanel=window.InterlineNetwork.mount(root,{
        prefix:"/api/wl/network",request:api});
      else void state.networkPanel.refresh();
    }
  }
  window.wlPanel?.(name);
  closeMobileMenu();
  window.scrollTo({top:0,behavior:"smooth"});
  errorText("");
}
function closeMobileMenu(){
  $("#wlNavigation").classList.remove("open");
  $("#wlBackdrop").classList.add("hidden");
  $("#wlMobileMenu").setAttribute("aria-expanded","false");
}
$("#wlMobileMenu").addEventListener("click",()=>{
  const open=!$("#wlNavigation").classList.contains("open");
  $("#wlNavigation").classList.toggle("open",open);
  $("#wlBackdrop").classList.toggle("hidden",!open);
  $("#wlMobileMenu").setAttribute("aria-expanded",String(open));
});
$("#wlBackdrop").addEventListener("click",closeMobileMenu);
document.addEventListener("keydown",event=>{if(event.key==="Escape")closeMobileMenu();});
window.addEventListener("resize",()=>{if(window.innerWidth>820)closeMobileMenu();});
$$(".tab").forEach(btn=>btn.addEventListener("click",()=>activate(btn.dataset.tab)));
$("#loginForm").addEventListener("submit",async event=>{
  event.preventDefault();errorText("");
  const btn=event.currentTarget.querySelector("button");
  btn.disabled=true;
  try{
    const data=await api("/api/wl/login",{method:"POST",body:JSON.stringify({
      code,email:$("#loginEmail").value,password:$("#loginPassword").value
    })});
    if(data.brand)applyBrand(data.brand);
    showAuth(data.account,data.csrf,{walletConfigured:false});
    const fresh=await api("/api/wl/session");
    if(fresh.brand)applyBrand(fresh.brand);
    displayFinance(fresh.finance);
    $("#loginPassword").value="";
  }catch(error){errorText(error.message);}finally{btn.disabled=false;}
});
$("#logoutBtn").addEventListener("click",async()=>{
  try{await api("/api/wl/logout",{method:"POST"});}catch{}
  location.href="/wl/"+encodeURIComponent(code);
});
$("#passwordForm").addEventListener("submit",async event=>{
  event.preventDefault();errorText("");
  const button=event.currentTarget.querySelector("button");button.disabled=true;
  try{
    await api("/api/wl/password",{method:"POST",body:JSON.stringify({
      currentPassword:$("#oldPassword").value,nextPassword:$("#newPassword").value
    })});
    alert("Senha alterada. Entre novamente com a nova senha.");
    location.href="/wl/"+encodeURIComponent(code);
  }catch(error){errorText(error.message);button.disabled=false;}
});

function selectOptions(items,first,selected){
  return '<option value="">'+esc(first)+'</option>'+items.map(item=>
    '<option value="'+esc(item.id)+'"'+(item.id===selected?' selected':'')+'>'+
    esc(item.name)+' · '+esc(item.city||item.pointName||"")+'</option>').join("");
}
function refreshClientPointSelectors(){
  for(const [id,label] of [
    ["analyticsStore","Todos os pontos"],["cashAnalyticsStore","Toda a rede"],["stockPoint","Unidade principal"],
    ["wlClientPoint","Cliente direto do MASTER White Label"],
    ["wlQuotePoint","Venda direta do MASTER White Label"],
    ["wlPointCommissionPoint","Selecione a unidade"]
  ]){
    const node=$("#"+id),current=node.value;
    node.innerHTML=selectOptions(state.points.filter(p=>p.active),label,current);
    if(current&&state.points.some(p=>p.active&&p.id===current))node.value=current;
  }
}
function refreshFixedClientSelectors(){
  const clients=state.clients.filter(c=>c.active);
  for(const [id,empty] of [
    ["wlQuoteClient","Cotação avulsa / sem cliente cadastrado"],
    ["wlCollectionClient","Preencher manualmente"]
  ]){
    const node=$("#"+id),current=node.value;
    node.innerHTML=selectOptions(clients,empty,current);
    if(current&&clients.some(c=>c.id===current))node.value=current;
  }
}
function resetFixedClientForm(){
  $("#wlClientForm").reset();
  $("#wlClientId").value="";
  $("#wlClientPoint").value="";
  $("#wlClientCommissionOverride").value="";
}
function renderClients(){
  const master=state.account?.role==="WL_MASTER";
  const query=$("#clientSearch").value.trim().toLowerCase();
  const clients=state.clients.filter(c=>(c.name+" "+c.email).toLowerCase().includes(query));
  $("#wlClientsList").innerHTML=clients.length?clients.map(c=>{
    const point=c.pointName||"Cliente direto";
    const commission=master?(c.pointId
      ?'<small>Comissão ponto: '+(c.pointCommissionOverride==null
          ?Number(c.pointCommissionDefault||0).toLocaleString("pt-BR",{maximumFractionDigits:2})+"% (padrão)"
          :Number(c.pointCommissionOverride).toLocaleString("pt-BR",{maximumFractionDigits:2})+"% (especial)")+
        ' da parcela White Label</small>':""):"";
    return '<div class="list-item wl-fixed-client-item"><div><strong>'+esc(c.name)+'</strong>'+
      '<span>'+esc(point)+' · '+esc(c.city||"Sem endereço")+' · '+esc(c.phone||"Sem telefone")+'</span>'+
      '<small>'+esc(c.document||"Sem CPF/CNPJ")+' · '+(c.active?"Ativo":"Inativo")+'</small>'+
      commission+'</div><div class="list-price"><button class="ghost" type="button" data-client-edit="'+esc(c.id)+'">Editar</button>'+
      (master&&c.active?'<button class="primary" type="button" data-client-access="'+esc(c.id)+'">Gerar acesso do cliente</button>':"")+
      (master?'<button class="ghost" type="button" data-client-status="'+esc(c.id)+'" data-active="'+(c.active?"false":"true")+'">'+(c.active?"Desativar":"Reativar")+'</button>':"")+
      '</div></div>';
  }).join(""):'<div class="empty">Nenhum cliente fixo cadastrado nesta unidade.</div>';
  refreshFixedClientSelectors();
}
async function loadClients(){
  try{
    const result=await api("/api/wl/clients");
    state.clients=Array.isArray(result.clients)?result.clients:[];
    renderClients();
  }catch(error){errorText(error.message);}
}
$("#wlRefreshClients").addEventListener("click",loadClients);
$("#wlClearClient").addEventListener("click",resetFixedClientForm);
$("#wlClientsList").addEventListener("click",async event=>{
  const access=event.target.closest("[data-client-access]");
  if(access){
    const selected=state.clients.find(x=>x.id===access.dataset.clientAccess);
    if(!selected)return;
    if(!selected.email){errorText("Cadastre primeiro o e-mail do cliente.");return;}
    if(!confirm("Gerar um novo acesso para "+selected.name+"? Caso já exista, a senha anterior e as sessões abertas serão invalidadas."))return;
    access.disabled=true;errorText("");
    try{
      const result=await api("/api/wl/clients/"+encodeURIComponent(selected.id)+"/access",{method:"POST",body:"{}"});
      credentials("Portal do cliente: "+location.origin+result.loginUrl+
        "\nE-mail: "+result.email+"\nSenha temporária: "+result.temporaryPassword+
        "\nTroca de senha obrigatória no primeiro acesso.");
    }catch(error){errorText(error.message);}finally{access.disabled=false;}
    return;
  }
  const edit=event.target.closest("[data-client-edit]");
  if(edit){
    const c=state.clients.find(item=>item.id===edit.dataset.clientEdit);
    if(!c)return;
    for(const [input,key] of [["wlClientId","id"],["wlClientName","name"],
      ["wlClientDocument","document"],["wlClientPhone","phone"],["wlClientEmail","email"],
      ["analyticsStore","Todos os pontos"],["cashAnalyticsStore","Toda a rede"],["stockPoint","Unidade principal"],
    ["wlClientPoint","pointId"],["wlClientStreet","street"],["wlClientNumber","number"],
      ["wlClientNeighborhood","neighborhood"],["wlClientCep","cep"],["wlClientCity","city"],
      ["wlClientState","state"],["wlClientNotes","notes"]]){
      $("#"+input).value=c[key]||"";
    }
    $("#wlClientCommissionOverride").value=c.pointCommissionOverride==null?"":c.pointCommissionOverride;
    $("#wlClientForm").scrollIntoView({behavior:"smooth",block:"start"});
    return;
  }
  const toggle=event.target.closest("[data-client-status]");
  if(toggle){
    if(!confirm("Alterar a situação deste cliente fixo?"))return;
    toggle.disabled=true;
    try{
      await api("/api/wl/clients/"+encodeURIComponent(toggle.dataset.clientStatus)+"/status",{
        method:"PATCH",body:JSON.stringify({active:toggle.dataset.active==="true"})});
      await loadClients();
    }catch(error){errorText(error.message);toggle.disabled=false;}
  }
});
$("#wlClientForm").addEventListener("submit",async event=>{
  event.preventDefault();errorText("");
  const btn=event.currentTarget.querySelector('button[type="submit"]');btn.disabled=true;
  const master=state.account?.role==="WL_MASTER";
  const id=$("#wlClientId").value;
  const data={name:$("#wlClientName").value,document:$("#wlClientDocument").value,
    phone:$("#wlClientPhone").value,email:$("#wlClientEmail").value,
    street:$("#wlClientStreet").value,number:$("#wlClientNumber").value,
    neighborhood:$("#wlClientNeighborhood").value,cep:$("#wlClientCep").value,
    city:$("#wlClientCity").value,state:$("#wlClientState").value,
    notes:$("#wlClientNotes").value};
  if(master){
    data.pointId=$("#wlClientPoint").value||null;
    data.pointCommissionOverride=$("#wlClientCommissionOverride").value||null;
    data.active=state.clients.find(item=>item.id===id)?.active!==false;
  }
  try{
    await api(id?"/api/wl/clients/"+encodeURIComponent(id):"/api/wl/clients",{
      method:id?"PUT":"POST",body:JSON.stringify(data)});
    resetFixedClientForm();
    await loadClients();
  }catch(error){errorText(error.message);}finally{btn.disabled=false;}
});
$("#wlPointCommissionPoint").addEventListener("change",()=>{
  const point=state.points.find(p=>p.id===$("#wlPointCommissionPoint").value);
  $("#wlPointCommissionRate").value=point?.pointCommissionPercent??0;
});
$("#wlPointCommissionForm").addEventListener("submit",async event=>{
  event.preventDefault();errorText("");
  const pointId=$("#wlPointCommissionPoint").value;
  if(!pointId){errorText("Selecione um ponto para ajustar a comissão.");return;}
  const btn=event.currentTarget.querySelector('button[type="submit"]');btn.disabled=true;
  try{
    const saved=await api("/api/wl/points/"+encodeURIComponent(pointId)+"/commission",{
      method:"PATCH",body:JSON.stringify({pointCommissionPercent:Number($("#wlPointCommissionRate").value)})});
    const point=state.points.find(p=>p.id===pointId);
    if(point)point.pointCommissionPercent=saved.pointCommissionPercent;
    await loadClients();
  }catch(error){errorText(error.message);}finally{btn.disabled=false;}
});
$("#wlQuoteClient").addEventListener("change",()=>{
  const c=state.clients.find(x=>x.id===$("#wlQuoteClient").value);
  if(!c)return;
  if(c.cep&&c.cep.length===8)$("#quoteOrigin").value=c.cep.replace(/^(\d{5})(\d{3})$/,"$1-$2");
  if(state.account?.role==="WL_MASTER")$("#wlQuotePoint").value=c.pointId||"";
});
$("#wlQuotePoint").addEventListener("change",()=>{
  const c=state.clients.find(x=>x.id===$("#wlQuoteClient").value);
  if(c&&c.pointId!==($("#wlQuotePoint").value||null))$("#wlQuoteClient").value="";
});
$("#wlCollectionClient").addEventListener("change",()=>{
  const c=state.clients.find(x=>x.id===$("#wlCollectionClient").value);
  if(!c)return;
  for(const [target,key] of [["wlCollectionName","name"],["wlCollectionPhone","phone"],
    ["wlCollectionDocument","document"],["wlCollectionStreet","street"],
    ["wlCollectionNumber","number"],["wlCollectionNeighborhood","neighborhood"],
    ["wlCollectionCep","cep"],["wlCollectionCity","city"],["wlCollectionState","state"]]){
    $("#"+target).value=c[key]||"";
  }
  if(state.account?.role==="WL_MASTER")$("#wlCollectionPoint").value=c.pointId||"";
});

const collectionLabels={REQUESTED:"Solicitada",ASSIGNED:"Atribuída",IN_ROUTE:"Em rota",COLLECTED:"Coletada",CANCELED:"Cancelada"};
const collectionDate=value=>{
  if(!value)return "A combinar";
  const date=new Date(value);
  return Number.isFinite(date.getTime())?date.toLocaleString("pt-BR",{dateStyle:"short",timeStyle:"short"}):"A combinar";
};
function refreshCollectionPointSelect(){
  const host=$("#wlCollectionPoint");
  const selected=host.value;
  host.innerHTML='<option value="">Aguardar distribuição pelo MASTER</option>'+
    state.points.filter(p=>p.active).map(p=>
      '<option value="'+esc(p.id)+'">'+esc(p.name)+' · '+esc(p.city)+'/'+esc(p.state)+'</option>'
    ).join("");
  if(state.points.some(p=>p.active&&p.id===selected))host.value=selected;
}
function renderCollections(){
  const all=state.collections;
  $("#wlOpenCollections").textContent=all.filter(c=>!["COLLECTED","CANCELED"].includes(c.status)).length;
  const filter=$("#wlCollectionStatusFilter").value;
  const list=filter?all.filter(c=>c.status===filter):all;
  $("#wlCollectionsList").innerHTML=list.length?list.map(collection=>{
    const master=state.account?.role==="WL_MASTER";
    const point=state.points.find(p=>p.id===collection.pointId);
    const address=collection.address||{};
    const location=[address.street,address.number,address.neighborhood,address.city+"/"+address.state,address.cep]
      .filter(Boolean).join(", ");
    const status=collectionLabels[collection.status]||collection.status;
    const terminal=["COLLECTED","CANCELED"].includes(collection.status);
    const canAssign=master&&["REQUESTED","ASSIGNED"].includes(collection.status);
    const canRoute=collection.status==="ASSIGNED";
    const canComplete=["ASSIGNED","IN_ROUTE"].includes(collection.status);
    const canCancel=master&&!terminal;
    const assign=canAssign?
      '<div class="wl-collection-assignment"><label>Unidade responsável<select data-collection-point>'+
      '<option value="">Escolha a unidade</option>'+state.points.filter(p=>p.active).map(p=>
        '<option value="'+esc(p.id)+'"'+(p.id===collection.pointId?' selected':'')+'>'+
        esc(p.name)+' · '+esc(p.city)+'</option>').join("")+
      '</select></label><label>Motorista / responsável<input data-collection-driver maxlength="100" value="'+esc(collection.driverName||"")+'" placeholder="Nome do responsável"></label>'+
      '<button class="ghost" type="button" data-collection-action="assign">Atribuir</button></div>':"";
    const buttons=(canRoute?'<button class="ghost" type="button" data-collection-action="IN_ROUTE">Iniciar rota</button>':"")+
      (canComplete?'<button class="primary" type="button" data-collection-action="COLLECTED">Confirmar coleta</button>':"")+
      (canCancel?'<button class="ghost" type="button" data-collection-action="CANCELED">Cancelar</button>':"");
    return '<article class="wl-collection-item" data-collection-id="'+esc(collection.id)+'">'+
      '<div class="wl-collection-header"><div><small class="quote-source">COLETA · '+esc(status)+'</small>'+
      '<strong>'+esc(collection.requesterName)+'</strong><span>'+esc(collection.requesterPhone)+'</span></div>'+
      '<span class="wl-collection-status wl-status-'+esc(collection.status)+'">'+esc(status)+'</span></div>'+
      '<div class="wl-collection-details"><span>'+esc(collection.packageCount)+' pacote(s)</span>'+
      '<span>'+esc(location)+'</span><span>Agendamento: '+esc(collectionDate(collection.scheduledFor))+'</span>'+
      '<span>Unidade: '+esc(point?.name||"Aguardando distribuição")+'</span>'+
      (collection.driverName?'<span>Responsável: '+esc(collection.driverName)+'</span>':"")+
      (collection.notes?'<span>Observações: '+esc(collection.notes)+'</span>':"")+
      '</div>'+assign+(buttons?'<div class="action-row wl-collection-status-actions">'+buttons+'</div>':"")+
      '</article>';
  }).join(""):'<div class="empty">Nenhuma ordem de coleta encontrada para este filtro.</div>';
}
async function loadCollections(){
  try{
    const result=await api("/api/wl/collections");
    state.collections=Array.isArray(result.collections)?result.collections:[];
    renderCollections();
  }catch(error){errorText(error.message);}
}
$("#wlCollectionStatusFilter").addEventListener("change",renderCollections);
$("#wlRefreshCollections").addEventListener("click",loadCollections);
$("#wlQuoteCollectionShortcut").addEventListener("click",()=>{
  const origin=digit($("#quoteOrigin").value);
  if(origin.length===8&&!$("#wlCollectionCep").value)$("#wlCollectionCep").value=origin.replace(/^(\d{5})(\d{3})$/,"$1-$2");
  activate("collections");
  $("#wlCollectionForm").scrollIntoView({behavior:"smooth",block:"start"});
});
$("#wlCollectionForm").addEventListener("submit",async event=>{
  event.preventDefault();errorText("");
  const btn=event.currentTarget.querySelector('button[type="submit"]');
  btn.disabled=true;
  try{
    if(!globalThis.crypto?.randomUUID)throw new Error("Seu navegador precisa oferecer conexão segura para cadastrar coletas.");
    if(!state.collectionRequestKey)state.collectionRequestKey=globalThis.crypto.randomUUID();
    const scheduled=$("#wlCollectionSchedule").value;
    const data={
      requestKey:state.collectionRequestKey,
      pointId:state.account.role==="WL_MASTER"?$("#wlCollectionPoint").value:null,
      requesterName:$("#wlCollectionName").value,
      requesterPhone:digit($("#wlCollectionPhone").value),
      requesterDocument:digit($("#wlCollectionDocument").value),
      packageCount:Number($("#wlCollectionPackages").value),
      address:{
        street:$("#wlCollectionStreet").value,number:$("#wlCollectionNumber").value,
        complement:$("#wlCollectionComplement").value,
        neighborhood:$("#wlCollectionNeighborhood").value,
        cep:digit($("#wlCollectionCep").value),city:$("#wlCollectionCity").value,
        state:$("#wlCollectionState").value
      },
      scheduledFor:scheduled?new Date(scheduled).toISOString():null,
      notes:$("#wlCollectionNotes").value
    };
    const result=await api("/api/wl/collections",{method:"POST",body:JSON.stringify(data)});
    state.collectionRequestKey=null;
    event.currentTarget.reset();
    $("#wlCollectionPoint").value="";
    await loadCollections();
    $("#wlCollectionsList").scrollIntoView({behavior:"smooth",block:"start"});
    alert(result.created?"Ordem de coleta registrada.":"Ordem de coleta já registrada anteriormente.");
  }catch(error){errorText(error.message);}finally{btn.disabled=false;}
});
$("#wlCollectionsList").addEventListener("click",async event=>{
  const button=event.target.closest("[data-collection-action]");
  if(!button)return;
  const item=button.closest("[data-collection-id]");
  const id=item?.dataset.collectionId,action=button.dataset.collectionAction;
  if(!id||!action)return;
  let url,body;
  if(action==="assign"){
    const pointId=item.querySelector("[data-collection-point]")?.value;
    const driverName=item.querySelector("[data-collection-driver]")?.value||"";
    if(!pointId){errorText("Selecione uma unidade ativa para atribuir a coleta.");return;}
    url="/api/wl/collections/"+encodeURIComponent(id)+"/assign";
    body={pointId,driverName};
  }else{
    if(action==="CANCELED"&&!confirm("Cancelar esta ordem de coleta?"))return;
    url="/api/wl/collections/"+encodeURIComponent(id)+"/status";
    body={status:action};
  }
  errorText("");button.disabled=true;
  try{
    await api(url,{method:"PATCH",body:JSON.stringify(body)});
    await loadCollections();
  }catch(error){errorText(error.message);button.disabled=false;}
});

function renderPoints(){
  $("#statPoints").textContent=state.points.length;
  refreshCollectionPointSelect();
  refreshClientPointSelectors();
  const select=$("#employeePoint");
  select.innerHTML='<option value="">Selecione uma unidade ativa</option>'+
    state.points.filter(point=>point.active).map(point=>
      '<option value="'+esc(point.id)+'">'+esc(point.name)+' · '+esc(point.city)+'/'+esc(point.state)+'</option>'
    ).join("");
  $("#pointsList").innerHTML=state.points.length?state.points.map(point=>
    '<div class="list-item"><div><strong>'+esc(point.name)+'</strong><span>'+
    esc(point.code)+' · '+esc(cep(point.cep))+' · '+esc(point.city)+'/'+esc(point.state)+
    '</span><small>'+esc(point.address)+', '+esc(point.number)+' · '+(point.active?"Ativo":"Inativo")+
    '</small></div><div class="list-price"><button class="ghost" type="button" data-edit-point="'+esc(point.id)+'">Editar</button></div></div>'
  ).join(""):'<div class="empty">Nenhum ponto cadastrado.</div>';
  $$("#pointsList [data-edit-point]").forEach(button=>button.addEventListener("click",()=>{
    const point=state.points.find(item=>item.id===button.dataset.editPoint);
    if(!point)return;
    for(const [id,key] of [["pointId","id"],["pointCode","code"],["pointName","name"],
      ["pointCep","cep"],["pointCity","city"],["pointState","state"],
      ["pointAddress","address"],["pointNumber","number"]]){
      $("#"+id).value=point[key];
    }
    $("#pointActive").checked=point.active;
    $("#pointForm").scrollIntoView({behavior:"smooth",block:"start"});
  }));
}
async function loadPoints(){
  try{
    const result=await api("/api/wl/points");
    state.points=result.points||[];
    renderPoints();
  }catch(error){errorText(error.message);}
}
$("#reloadPoints").addEventListener("click",loadPoints);
$("#resetPoint").addEventListener("click",()=>{
  $("#pointForm").reset();$("#pointId").value="";
});
$("#pointForm").addEventListener("submit",async event=>{
  event.preventDefault();errorText("");
  const btn=event.currentTarget.querySelector('button[type="submit"]');btn.disabled=true;
  const id=$("#pointId").value;
  const data={
    code:$("#pointCode").value,name:$("#pointName").value,
    cep:digit($("#pointCep").value),city:$("#pointCity").value,
    state:$("#pointState").value,address:$("#pointAddress").value,
    number:$("#pointNumber").value,active:$("#pointActive").checked
  };
  try{
    await api(id?"/api/wl/points/"+encodeURIComponent(id):"/api/wl/points",{
      method:id?"PUT":"POST",body:JSON.stringify(data)
    });
    $("#pointForm").reset();$("#pointId").value="";
    await loadPoints();
  }catch(error){errorText(error.message);}finally{btn.disabled=false;}
});
function routeLine(route){
  const left=esc(cep(route.originStart))+"–"+esc(cep(route.originEnd));
  const right=esc(cep(route.destinationStart))+"–"+esc(cep(route.destinationEnd));
  return '<div class="list-item"><div><strong>'+esc(route.name)+'</strong>'+
    '<span>'+left+' → '+right+'</span><small>'+route.minWeight+' a '+route.maxWeight+' g · '+
    route.days+' dia(s) · '+(route.active?"Ativa":"Inativa")+'</small></div>'+
    '<div class="list-price"><strong>'+money(route.price)+'</strong><small>+ '+money(route.perKg)+'/kg</small>'+
    (state.account?.role==="WL_MASTER"?'<button class="ghost" data-edit="'+esc(route.id)+'" type="button">Editar</button>':"")+
    '</div></div>';
}
function renderRoutes(){
  $("#statRoutes").textContent=state.routes.length;
  $("#statActiveRoutes").textContent=state.routes.filter(r=>r.active).length;
  $("#routesList").innerHTML=state.routes.length
    ?state.routes.map(routeLine).join("")
    :'<div class="empty">Nenhuma rota cadastrada. O MASTER pode criar a primeira tarifa acima.</div>';
  $$("#routesList [data-edit]").forEach(button=>button.addEventListener("click",()=>{
    const item=state.routes.find(route=>route.id===button.dataset.edit);
    if(!item)return;
    for(const [id,key] of [["tariffId","id"],["routeName","name"],["originStart","originStart"],
      ["originEnd","originEnd"],["destinationStart","destinationStart"],["destinationEnd","destinationEnd"],
      ["minWeight","minWeight"],["maxWeight","maxWeight"],["routePrice","price"],
      ["routePerKg","perKg"],["routeDays","days"]]){
      $("#"+id).value=item[key];
    }
    $("#routeActive").checked=item.active;
    $("#tariffForm").scrollIntoView({behavior:"smooth",block:"start"});
  }));
  $("#tariffForm").classList.toggle("hidden",state.account?.role!=="WL_MASTER");
}
async function loadRoutes(){
  try{
    const response=await api("/api/wl/routes");
    state.routes=response.routes||[];
    renderRoutes();
  }catch(error){errorText(error.message);}
}
$("#reloadRoutes").addEventListener("click",loadRoutes);
$("#resetTariff").addEventListener("click",()=>{
  $("#tariffForm").reset();
  $("#tariffId").value="";
});
$("#tariffForm").addEventListener("submit",async event=>{
  event.preventDefault();errorText("");
  const button=event.currentTarget.querySelector('button[type="submit"]');button.disabled=true;
  const id=$("#tariffId").value;
  const data={
    name:$("#routeName").value,
    originStart:digit($("#originStart").value),originEnd:digit($("#originEnd").value),
    destinationStart:digit($("#destinationStart").value),destinationEnd:digit($("#destinationEnd").value),
    minWeight:Number($("#minWeight").value),maxWeight:Number($("#maxWeight").value),
    price:Number($("#routePrice").value),perKg:Number($("#routePerKg").value),
    days:Number($("#routeDays").value),active:$("#routeActive").checked
  };
  try{
    await api(id?"/api/wl/routes/"+encodeURIComponent(id):"/api/wl/routes",
      {method:id?"PUT":"POST",body:JSON.stringify(data)});
    $("#tariffForm").reset();$("#tariffId").value="";
    await loadRoutes();
  }catch(error){errorText(error.message);}finally{button.disabled=false;}
});
// Mesmo catálogo local de logomarcas utilizado nas cotações do Postal Balcão.
// Não confiar em URL arbitrária recebida de APIs de frete.
function quoteCarrierLogo(option){
  if(option?.source==="OWN"){
    const ownLogo=String(state.brand?.logoUrl||"").trim();
    return /^https:\/\/[^\s"'<>]+$/i.test(ownLogo)?ownLogo:"";
  }
  const local=globalThis.PostalBrand?.carrierLogo?.(option?.carrier)||"";
  return /^\/assets\/brands\/[a-z0-9-]+\.(?:svg|png)$/i.test(local)?local:"";
}
function quoteCarrierMark(option){
  const name=String(option?.carrier||state.brand?.name||"Transportadora");
  const initials=name.trim().split(/\s+/).slice(0,2).map(part=>part.charAt(0)).join("").toUpperCase()||"TR";
  const fallback='<span class="wl-quote-carrier-fallback'+(quoteCarrierLogo(option)?' hidden':'')+'" aria-hidden="true">'+esc(initials)+'</span>';
  const src=quoteCarrierLogo(option);
  return '<span class="wl-quote-carrier-mark">'+
    (src?'<img class="wl-quote-carrier-logo" src="'+esc(src)+'" alt="Logomarca de '+esc(name)+'" width="100" height="40" loading="lazy" decoding="async">':"")+
    fallback+'</span>';
}
function quotePrice(option,role){
  const price='<span>Frete</span><strong>'+money(option.total)+'</strong>';
  if(role!=="WL_MASTER"||option.masterShare==null)
    return '<div class="result-block">'+price+'</div>';
  const detail=(option.pointShare>0?'<small>Ponto parceiro: '+money(option.pointShare)+'</small>':"")+
    (option.postalShare!=null?'<small>Postal: '+money(option.postalShare)+'</small>':"");
  return '<button type="button" class="result-block result-price price-reveal" aria-pressed="false">'+
    '<span class="wl-customer-price">'+price+'<small>Passe o mouse ou toque para ver sua comissão</small></span>'+
    '<span class="wl-earning"><span>Sua comissão</span><strong>'+money(option.masterShare)+'</strong>'+detail+'</span></button>';
}
function bindCommission(button){
  const reveal=show=>button.setAttribute("aria-pressed",String(show));
  button.onpointerenter=e=>{if(e.pointerType==="mouse")reveal(true);};
  button.onpointerleave=e=>{if(e.pointerType==="mouse")reveal(false);};
  button.onclick=()=>reveal(button.getAttribute("aria-pressed")!=="true");
  button.onblur=()=>reveal(false);
  button.onkeydown=e=>{if(e.key==="Escape")reveal(false);};
}
function activateQuoteLogoFallbacks(){
  $$("#quoteResults .wl-quote-carrier-logo").forEach(img=>{
    img.addEventListener("error",()=>{
      img.classList.add("hidden");
      img.parentElement?.querySelector(".wl-quote-carrier-fallback")?.classList.remove("hidden");
    },{once:true});
  });
}
$("#quoteForm").addEventListener("input",()=>{
  $("#wlTools").classList.add("hidden");
  state.quoteVersion=(state.quoteVersion||0)+1;
  $("#dimensionTotal").textContent=["Height","Width","Length"].reduce((n,key)=>n+Number($("#quote"+key).value),0)+" cm";
  $("#quoteResults").replaceChildren();
  $("#quoteComparisonStatus").textContent="";
});
$("#quoteForm").addEventListener("submit",async event=>{
  event.preventDefault();
  if(!window.wlFiscalReady?.())return;
  $("#wlTools").classList.add("hidden");
  const version=state.quoteVersion;
  errorText("");
  const button=event.currentTarget.querySelector('button[type="submit"]');
  button.disabled=true;
  state.lastOption=null;
  $("#postingEditor").replaceChildren();
  $("#quoteResults").textContent="Consultando as rotas próprias e as transportadoras da rede...";
  $("#quoteComparisonStatus").textContent="";
  const params=new URLSearchParams({
    origin:digit($("#quoteOrigin").value),
    destination:digit($("#quoteDestination").value),
    weight:String(Math.round(Number($("#quoteWeight").value)*1000)),
    length:$("#quoteLength").value,
    width:$("#quoteWidth").value,
    height:$("#quoteHeight").value,
    declaredValue:$("#quoteDeclaredValue").value||"0",
    clientId:$("#wlQuoteClient").value||"",
    ...(state.account.role==="WL_MASTER"?{pointId:$("#wlQuotePoint").value||""}:{})
  });
  try {
    const result=await api("/api/wl/quote?"+params);
    if(version!==state.quoteVersion)return;
    const options=Array.isArray(result.options)?result.options:[];
    const cheapest=Math.min(...options.map(o=>o.total));
    const fastest=Math.min(...options.map(o=>o.days||Infinity));
    const ownCount=Number(result.count?.own||0);
    const integratedCount=Number(result.count?.integrated||0);
    const stateText=result.integrated?.status==="UNAVAILABLE"
      ?"Rede integrada temporariamente indisponível. As tarifas próprias continuam disponíveis."
      :result.integrated?.status==="NONE"
      ?"A rede integrada não apresentou tarifas para este trajeto, peso e dimensões."
      :"Opções da rede integrada consultadas em tempo real.";
    $("#quoteComparisonStatus").textContent=
      ownCount+" rota(s) própria(s) · "+integratedCount+" opção(ões) integrada(s). "+stateText;
    $("#quoteResults").innerHTML=options.length
      ?'<p class="note">Escolha uma transportadora. A tarifa de pagamento aparece no fechamento.</p>'+
        options.map((option,index)=>{
          const own=option.source==="OWN";
          const carrier=esc(option.carrier||state.brand?.name||"Transportadora");
          const service=esc(option.name||"Serviço");
          const type=own?"Rota própria":"Transportadora integrada";
          const deadline=Number(option.days)>0?Number(option.days)+" dia(s) previstos":"Prazo sob consulta";
          const badge=option.total===cheapest?"Menor preço":option.days===fastest?"Mais rápido":"";
          return '<div class="result-card quote-option"><div class="wl-quote-carrier-profile">'+
            quoteCarrierMark(option)+
            '<div class="wl-quote-carrier-copy"><small class="quote-source">'+esc(type)+'</small>'+
            '<strong>'+carrier+'</strong><span>'+service+'</span>'+(badge?'<em class="result-badge">'+badge+'</em>':'')+'</div></div>'+
            '<div class="result-block"><span>Prazo</span><strong>'+esc(deadline)+'</strong></div>'+
            quotePrice(option,state.account.role)+
            (own?'<small>Somente cotação</small>':'<button class="select-btn" type="button" data-posting="'+index+'">Selecionar</button>')+'</div>';
        }).join("")
      :'<div class="empty">Nenhuma opção disponível para os dados informados. Verifique as rotas e tente novamente.</div>';
    $("#wlTools").classList.toggle("hidden",!options.length);
    const cards=$$("#quoteResults .quote-option");
    const order=()=>cards.map((card,i)=>({card,o:options[i]})).sort((a,b)=>
       $("#quoteSort").value==="deadline"?(a.o.days||Infinity)-(b.o.days||Infinity):a.o.total-b.o.total);
    $("#quoteSort").onchange=()=>order().forEach(({card})=>$("#quoteResults").append(card));
    $("#quoteSort").onchange();
    $("#shareQuoteBtn").onclick=async()=>{
      const text=order().map(({o})=>[o.carrier,o.name,money(o.total),o.days?o.days+" dia(s)":"Prazo sob consulta"].join(" · ")).join("\n");
      try{
        if(navigator.share)await navigator.share({text});
        else{await navigator.clipboard.writeText(text);alert("Comparação copiada.");}
      }catch(e){if(e.name!=="AbortError")errorText("Não foi possível compartilhar a comparação.");}
    };
    activateQuoteLogoFallbacks();
    $$("#quoteResults .price-reveal").forEach(bindCommission);
    $$("#quoteResults [data-posting]").forEach(btn=>btn.onclick=()=>editPosting(options[btn.dataset.posting],Object.fromEntries(params)));
  }catch(error){
    $("#quoteResults").textContent="";
    $("#quoteComparisonStatus").textContent="";
    errorText(error.message);
  }finally{button.disabled=false;}
});
async function loadUsers(){
  try{
    const data=await api("/api/wl/users");
    $("#userList").innerHTML=data.users.map(user=>
      '<div class="list-item"><div><strong>'+esc(user.name)+'</strong><span>'+esc(user.email)+'</span>'+
      '<small>'+(user.role==="WL_MASTER"?"MASTER":"Operador")+
      (user.pointId?" · "+esc(state.points.find(p=>p.id===user.pointId)?.name||"Unidade vinculada"):"")+'</small></div><div class="list-price">'+
      '<span>'+(user.active?"Ativo":"Suspenso")+'</span>'+
      (user.role==="WL_OPERATOR"?'<button class="ghost" data-user="'+esc(user.id)+'" data-active="'+(user.active?"false":"true")+'" type="button">'+
       (user.active?"Suspender":"Reativar")+'</button>':"")+'</div></div>'
    ).join("")||'<div class="empty">Nenhum colaborador cadastrado.</div>';
    $$("#userList [data-user]").forEach(button=>button.addEventListener("click",async()=>{
      if(!confirm("Alterar o acesso deste colaborador?"))return;
      try{
        await api("/api/wl/users/"+encodeURIComponent(button.dataset.user),{
          method:"PATCH",body:JSON.stringify({active:button.dataset.active==="true"})});
        await loadUsers();
      }catch(error){errorText(error.message);}
    }));
  }catch(error){errorText(error.message);}
}
function credentials(content){
  $("#credentialText").textContent=content;
  $("#credentialsDialog").showModal();
}
$("#userForm").addEventListener("submit",async event=>{
  event.preventDefault();errorText("");
  const button=event.currentTarget.querySelector("button");button.disabled=true;
  try{
    const result=await api("/api/wl/users",{method:"POST",body:JSON.stringify({
      name:$("#employeeName").value,email:$("#employeeEmail").value,pointId:$("#employeePoint").value
    })});
    credentials("Portal: "+location.href+"\nE-mail: "+result.user.email+"\nSenha temporária: "+result.temporaryPassword);
    event.currentTarget.reset();await loadUsers();
  }catch(error){errorText(error.message);}finally{button.disabled=false;}
});
$("#closeCredentials").addEventListener("click",()=>{
  $("#credentialText").textContent="";
  $("#credentialsDialog").close();
});
$("#copyCredentials").addEventListener("click",async()=>{
  try{await navigator.clipboard.writeText($("#credentialText").textContent);
    $("#copyCredentials").textContent="Copiado!";
  }catch{alert("Selecione o texto para copiar.");}
});
(async()=>{
  if(!/^[A-Z0-9][A-Z0-9_-]{2,29}$/.test(code)){
    errorText("Endereço de transportadora inválido.");return;
  }
  try{
    await loadBrand();
    const current=await api("/api/wl/session").catch(()=>null);
    if(current?.ok){if(current.brand)applyBrand(current.brand);showAuth(current.account,current.csrf,current.finance);}
  }catch(error){errorText(error.message);}
})();

function quoteView(show){
 $("#quoteStage").classList.toggle("hidden",!show);
 $("#postingEditor").classList.toggle("hidden",show);
 $("#wlPageTitle").textContent=show?"Simular Frete":"Nova postagem";
 window.scrollTo({top:0});
}
function wlPaymentLabel(method){
 return ({PIX:"PIX",CARTAO:"Cartão de crédito",DINHEIRO:"Dinheiro"})[method]||"PIX";
}
function editPosting(option,args){
 const p=option.posting;
 const payments=p?.payments||option.paymentPreview;
 const editor=$("#postingEditor");
 if(state.lastOption===option&&editor.querySelector("form")){quoteView(false);return;}
 state.lastOption=option;
 const client=state.clients.find(c=>c.id===args.clientId);
 const party=(key,title,zip,person={})=>`<article class="form-panel">
   <div class="form-panel-head"><span class="step-number">${title[0]}</span><div><h3>${title.slice(3)}</h3><p>CEP ${esc(cep(zip))} · Para alterar o CEP, volte à cotação.</p></div></div>
   <div class="fields grid-form">${Object.entries({name:"Nome completo / Razão social",document:"CPF ou CNPJ",phone:"Telefone",email:"E-mail",number:"Número",address:"Logradouro",neighborhood:"Bairro",complement:"Complemento",city:"Cidade / UF"})
   .map(([k,label])=>'<label>'+label+'<input name="'+key+'_'+k+'" value="'+esc(person[k]||"")+'" maxlength="120" '+(["complement","email"].includes(k)?"":"required")+'></label>').join("")}</div></article>`;
 const blocked=Number(args.declaredValue)<=0?"Volte à cotação e informe o valor declarado.":!state.brand?.postingPix?
   "O MASTER Postal precisa validar a carteira e liberar os pagamentos para esta empresa.":"Pagamento indisponível para esta oferta. Refaça a cotação.";
 editor.innerHTML=`<div class="shipment-head"><div><div class="eyebrow">NOVA POSTAGEM</div><h1>Dados da encomenda</h1>
   <p>${esc(option.carrier)} · ${esc(option.name)} · ${option.days?esc(option.days)+" dias":"Prazo sob consulta"}</p></div>
   <button type="button" class="ghost" data-back>← Voltar à cotação</button></div>
   <div class="shipment-selected-bar"><div><span>Transportadora</span><strong>${esc(option.carrier)}</strong></div><div><span>Serviço</span><strong>${esc(option.name)}</strong></div><div><span>Prazo</span><strong>${option.days?esc(option.days)+" dias":"Sob consulta"}</strong></div><div><span>Total do cliente</span><strong data-customer-total>${p?money(p.total):"A confirmar"}</strong></div></div>
   ${p?"":'<p class="card" role="status">'+esc(blocked)+'</p>'}
   <form class="shipment-form"><div class="shipment-grid">${party("sender","1. Remetente",args.origin,client?{...client,address:client.street}:{})}
   ${party("recipient","2. Destinatário",args.destination)}</div>
   <article class="form-panel"><div class="form-panel-head"><span class="step-number">3</span><div><h3>Conteúdo e documento</h3><p>1 caixa · ${Number(args.weight)/1000} kg · ${args.length} × ${args.width} × ${args.height} cm · Valor declarado ${money(args.declaredValue)}</p></div></div>
   <label><input type="radio" name="doc" value="declaration" checked> Declaração de conteúdo</label>
   <label><input type="radio" name="doc" value="invoice"> Nota fiscal</label>
   <div class="fields hidden" data-invoice><label>Chave da NF-e<input name="invoice" pattern="[0-9]{44}" maxlength="44" inputmode="numeric" required disabled></label></div>
   <div data-declaration><div data-items></div>
   <div class="section-head"><button type="button" class="ghost" data-add>+ Adicionar item</button><strong data-sum></strong></div></div></article>
   <article class="review-panel">
     <div><div class="eyebrow">CONFERÊNCIA E PAGAMENTO</div><h3>Antes de gerar a postagem</h3>
       <p>Confira os valores e os dados da encomenda. A emissão só será solicitada após o Asaas confirmar o pagamento ou repasse.</p></div>
     <div class="review-payment"><label>Forma de pagamento*<select name="paymentMethod" required ${payments?"":"disabled"}>
       ${["PIX","CARTAO","DINHEIRO"].filter(k=>!payments||payments[k]).map(k=>'<option value="'+k+'">'+wlPaymentLabel(k)+'</option>').join("")}
     </select></label>
       <div class="payment-breakdown"><div><span>Frete</span><strong>${money(option.total)}</strong></div>
       <div><span>Taxa de pagamento</span><strong data-fee>${p?money(p.fee):"—"}</strong></div>
       <div class="payment-total"><span>Total a cobrar</span><strong data-customer-total>${p?money(p.total):"A confirmar"}</strong></div></div>
     </div>
     <p data-payment-note role="status"></p>
     <div class="review-actions"><button class="ghost" type="button" data-preview>Prévia do comprovante</button>
       <button class="primary" type="submit" ${p?"":"disabled"}>Continuar para pagamento</button>
       <small>Pagamento e etiqueta são etapas separadas.</small><p role="alert"></p></div>
   </article></form><dialog data-proof><h3>Prévia do comprovante</h3><p>Sem valor de pagamento ou postagem</p><pre></pre><button type="button" class="ghost">Fechar</button></dialog>`;
 quoteView(false);
 const form=editor.querySelector("form");
 const methodField=form.elements.paymentMethod;
 const selectedPayment=()=>payments?.[methodField.value];
 methodField.onchange=()=>{
   const price=selectedPayment();
   if(!price)return;
   const cash=methodField.value==="DINHEIRO";
   editor.querySelectorAll("[data-customer-total]").forEach(el=>el.textContent=money(price.total));
   form.querySelector("[data-fee]").textContent=money(price.fee);
   form.querySelector("[data-payment-note]").textContent=!p?"Somente simulação. Nenhuma cobrança será gerada.":cash
    ?"Receba "+money(price.total)+" em dinheiro do cliente. Faça o repasse de "+money(price.checkoutTotal)+" via PIX em Meus Fretes. Não cobre o PIX do cliente."
    :methodField.value==="CARTAO"?"Pagamento à vista no ambiente seguro do Asaas.":"O cliente paga pelo PIX do Asaas.";
   form.querySelector('[type=submit]').textContent=!p?"Pagamento indisponível":cash?"Gerar PIX de repasse":"Continuar para pagamento";
 };
 methodField.onchange();
 const proof=editor.querySelector("[data-proof]");
 proof.querySelector("button").onclick=()=>proof.close();
 form.querySelector("[data-preview]").onclick=()=>{
   const data=new FormData(form);
   proof.querySelector("pre").textContent=[state.brand.name,option.carrier+" · "+option.name,
     "Remetente: "+(data.get("sender_name")||"—")+" · "+cep(args.origin),
     "Destinatário: "+(data.get("recipient_name")||"—")+" · "+cep(args.destination),
     data.get("invoice")||"Declaração de conteúdo","Valor declarado: "+money(args.declaredValue),
     "Frete: "+money(option.total),payments?wlPaymentLabel(methodField.value)+" · Tarifa: "+money(selectedPayment().fee):"",payments?"Total: "+money(selectedPayment().total):blocked].join("\n");
   proof.showModal();
 };
 const box=form.querySelector("[data-items]");
 const sum=()=>[...box.children].reduce((n,row)=>n+Number(row.querySelector('[name=quantity]').value)*Math.round(Number(row.querySelector('[name=value]').value)*100),0);
 const update=()=>{
   form.querySelector("[data-sum]").textContent="Itens: "+money(sum()/100)+" de "+money(args.declaredValue);
   form.querySelector("[data-add]").disabled=box.children.length>=50;
   box.firstElementChild.querySelector("button").disabled=box.children.length===1;
 };
 function add(){
   const row=document.createElement("div");
   row.className="fields wl-item";
   row.innerHTML=`<label>Descrição<input name="description" required minlength="3" maxlength="50"></label>
    <label>Quantidade<input name="quantity" type="number" min="1" max="1000" value="1" required></label>
    <label>Valor unitário (R$)<input name="value" type="number" step="0.01" min="0.01" value="${box.children.length?"":Number(args.declaredValue)}" required></label>
    <button class="ghost" type="button">Remover</button>`;
   row.querySelector("button").onclick=()=>{row.remove();update();};
   box.append(row);update();
 }
 add();
 form.querySelector("[data-add]").onclick=add;
 box.oninput=update;
 form.onchange=()=>{
   const invoice=form.elements.doc.value==="invoice";
   form.querySelector("[data-invoice]").classList.toggle("hidden",!invoice);
   form.elements.invoice.disabled=!invoice;
   form.querySelector("[data-declaration]").classList.toggle("hidden",invoice);
   box.querySelectorAll("input").forEach(i=>i.disabled=invoice);
 };
 window.wlFillDocument?.(form,add);
 const back=editor.querySelector("[data-back]");
 back.onclick=()=>{quoteView(true);$("#quoteResults").scrollIntoView();};
 form.onsubmit=async e=>{
   e.preventDefault();
   if(!p||state.submittingPosting)return;
   const data=new FormData(form);
   const read=key=>Object.fromEntries([...data].filter(([k])=>k.startsWith(key+"_")).map(([k,v])=>[k.split("_")[1],v]));
   const msg=form.querySelector("[role=alert]");
   const invoice=data.get("invoice");
   const items=invoice?undefined:[...box.children].map(row=>Object.fromEntries([...row.querySelectorAll("input")].map(i=>[i.name,i.value])));
   if(!invoice&&sum()!==Math.round(p.declared*100))return msg.textContent="A soma dos itens deve ser igual ao valor declarado.";
   const method=methodField.value;
   const {total,checkoutTotal}=selectedPayment();
   const question=method==="DINHEIRO"
     ?"Confirma que recebeu "+money(total)+" em dinheiro e deseja gerar o repasse PIX de "+money(checkoutTotal)+"?"
     :"Gerar cobrança real de "+money(total)+" por "+wlPaymentLabel(method)+" para "+option.carrier+"?";
   if(!confirm(question+" A emissão depende da confirmação do Asaas."))return;
   const btn=form.querySelector('[type=submit]');
   btn.disabled=back.disabled=methodField.disabled=state.submittingPosting=true;
   msg.textContent="Preparando pagamento…";
   try{
     const r=await api("/api/wl/postings",{method:"POST",body:JSON.stringify({id:p.id,method,total,checkoutTotal,
       sender:read("sender"),recipient:read("recipient"),invoice,items})});
     state.currentFrete=r.id;
     resetFrete();
     activate("fretes");
   }catch(error){msg.textContent=error.message;}
   finally{btn.disabled=back.disabled=methodField.disabled=state.submittingPosting=false;}
 };
}
function resetFrete(){
 state.lastOption=null;
 $("#quoteForm").reset();
 window.wlClearDocument?.();
 $("#wlTools").classList.add("hidden");
 $("#postingEditor").replaceChildren();
 $("#quoteComparisonStatus").textContent="";
 $("#quoteResults").replaceChildren();
 $("#dimensionTotal").textContent="45 cm";
 $("#freteSearch").value=$("#freteFilter").value=$("#fretePayment").value="";
 state.scan="";state.freightPage=0;
 quoteView(true);
}
const freightLabels={CREATING:"Preparando pagamento",WAITING:"Aguardando pagamento",VERIFY:"Conferindo recebimento",SENDING:"Pago · em emissão",
 CART:"Cliente pagou · etiqueta pendente",ISSUED:"Etiqueta disponível",CANCELED:"Cancelado",EXPIRED:"Pagamento expirado",REVIEW:"Conferência Postal · não repita a operação"};
const processing=["CREATING","VERIFY","SENDING","CART"];
function renderFretes(){
 const filter=$("#freteFilter").value,method=$("#fretePayment").value;
 const query=$("#freteSearch").value.toLowerCase().trim();
 const rows=(state.freights||[]).filter(r=>
   (!method||r.method===method)&&(!filter||filter===r.status||(filter==="processing"&&processing.includes(r.status))||(filter==="closed"&&["CANCELED","EXPIRED"].includes(r.status)))&&
   [r.id,r.tracking,r.recipient,r.service].join(" ").toLowerCase().includes(query));
 const page=state.freightPage||0;
 $("#ordersPendingCount").textContent=rows.filter(r=>r.status==="WAITING").length;
 $("#ordersReadyCount").textContent=rows.filter(r=>r.label).length;
 $("#ordersCommissionTotal").textContent=money(rows.reduce((n,r)=>n+Number(r.commission||0),0));
 $("#prevFrete").disabled=!page;
 $("#nextFrete").disabled=state.freights?.length!==50;
 $("#freteInfo").textContent="Página "+(page+1)+" · "+rows.length+" frete(s) · "+(state.freights||[]).filter(r=>r.status==="WAITING").length+" pagamento(s) pendente(s)";
 const link=(url,label,cls="ghost")=>url?'<a class="'+cls+'" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">'+label+'</a>':"";
 $("#postingHistory").innerHTML=rows.map(r=>`<article class="order-card ${state.currentFrete===r.id?"wl-current":""}">
   <div class="order-top"><div><div class="order-id">#${esc(r.id.slice(0,8).toUpperCase())} · ${esc(new Date(r.created_at).toLocaleString("pt-BR"))}</div>
   <h3>${esc(r.service)} <span>${esc(r.product)}</span></h3><p>${esc(r.recipient)} · ${esc(cep(r.origin))} → ${esc(cep(r.destination))}</p></div>
   <span class="order-status">${esc(freightLabels[r.status]||r.status)}</span></div>
   <div class="order-metrics"><div><span>Total cliente</span><strong>${money(r.total)}</strong></div>
   ${state.account.role==="WL_MASTER"?'<div><span>Sua receita</span><strong>'+money(r.commission)+'</strong></div>':'<div><span>Prazo</span><strong>'+esc(r.days||"—")+'</strong></div>'}
   <div><span>Pagamento</span><strong>${wlPaymentLabel(r.method)}</strong></div><div><span>Rastreio</span><strong>${esc(r.tracking||"—")}</strong></div></div>
   ${r.method==="DINHEIRO"&&r.status==="WAITING"?"<p>Repasse via PIX de "+money(r.remittance)+". Não cobre novamente do cliente.</p>":""}
   ${r.status==="CART"?"<p>"+(r.pdf_ready?"Etiqueta disponível. Aguardando rastreio.":r.provider_paid===true?"Postagem paga. Aguardando a etiqueta.":r.provider_paid===false?"Pagamento da postagem pendente. Não cobre o cliente novamente.":"Confirmando a postagem com a transportadora. Não repita o pagamento.")+"</p>":""}
   <div class="order-bottom"><span>${r.status==="WAITING"?"Após o pagamento, aguarde a confirmação automática nesta tela.":esc(freightLabels[r.status]||r.status)}</span>
   <div class="order-actions wl-actions">${link(r.url,r.method==="DINHEIRO"?"Pagar repasse PIX":r.method==="CARTAO"?"Pagar com cartão":"Abrir PIX no Asaas","primary")}${link(r.receipt,"Imprimir comprovante 80 mm")}${link(r.label,r.can_fetch&&!r.pdf_ready?"Buscar etiqueta":"Imprimir etiqueta")}${link(r.declaration,"Imprimir declaração de conteúdo")}</div></div>
   ${r.invoice?"<small>Envio com NF-e</small>":r.label&&!r.declaration?"<small>Declaração ainda não disponibilizada pela transportadora.</small>":""}</article>`).join("")||'<div class="empty">Nenhum frete encontrado nesta página.</div>';
}
async function loadPostings(){
 clearTimeout(state.freightTimer);
 const version=state.freightVersion=(state.freightVersion||0)+1;
 try{
   const rows=await api("/api/wl/postings?page="+(state.freightPage||0)+(state.scan?"&scan="+encodeURIComponent(state.scan):""));
   if(version!==state.freightVersion||state.screen!=="fretes")return;
   state.freights=rows;
   renderFretes();
   if(rows.some(r=>processing.includes(r.status)||r.status==="WAITING"||(r.label&&!r.invoice&&!r.declaration)))
     state.freightTimer=setTimeout(()=>{if(!document.hidden)void loadPostings();},12000);
 }catch(e){$("#freteInfo").textContent=e.message;}
}
$("#postingRefresh").onclick=loadPostings;
document.addEventListener("visibilitychange",()=>{
 if(state.screen==="fretes"&&!document.hidden)void loadPostings();
});
$("#freteSearch").oninput=$("#freteFilter").onchange=$("#fretePayment").onchange=renderFretes;
$("#newFrete").onclick=()=>{if(!state.submittingPosting){resetFrete();activate("quotes");}};
$("#prevFrete").onclick=()=>{state.freightPage=Math.max(0,(state.freightPage||0)-1);loadPostings();};
$("#nextFrete").onclick=()=>{state.freightPage=(state.freightPage||0)+1;loadPostings();};
