"use strict";

const crypto = require("crypto");
const dns = require("dns").promises;
const net = require("net");
const ipaddr = require("ipaddr.js");

function keyFromSecret(secret) {
  if (!secret) throw new Error("Chave de criptografia não configurada.");
  return crypto.createHash("sha256").update(String(secret)).digest();
}

function encryptCredentials(value, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyFromSecret(secret), iv);
  const plaintext = Buffer.from(JSON.stringify(value || {}), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["enc","v1",iv.toString("base64url"),tag.toString("base64url"),encrypted.toString("base64url")].join(":");
}

function decryptCredentials(blob, secret) {
  const parts = String(blob || "").split(":");
  if (parts.length !== 5 || parts[0] !== "enc" || parts[1] !== "v1") {
    throw new Error("Credencial de integração inválida.");
  }
  const iv = Buffer.from(parts[2], "base64url");
  const tag = Buffer.from(parts[3], "base64url");
  const encrypted = Buffer.from(parts[4], "base64url");
  const decipher = crypto.createDecipheriv("aes-256-gcm", keyFromSecret(secret), iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  return JSON.parse(plain);
}

function normalizeStoreUrl(raw) {
  let value = String(raw || "").trim();
  if (!value) throw new Error("Informe o endereço da loja.");
  if (!/^https?:\/\//i.test(value)) value = "https://" + value;
  const url = new URL(value);
  if (url.protocol !== "https:") throw new Error("A loja precisa usar HTTPS para conexão segura.");
  if (url.username || url.password) throw new Error("Não informe usuário ou senha dentro da URL.");
  url.hash = "";
  url.search = "";
  url.pathname = url.pathname.replace(/\/$/, "");
  return url.toString().replace(/\/$/, "");
}

function privateIpv4(ip) {
  try{return ipaddr.process(ip).range()!=="unicast";}catch{return true;}
}

function privateIpv6(ip) {
  try{return ipaddr.process(ip).range()!=="unicast";}catch{return true;}
}

async function assertPublicHttpsUrl(raw) {
  const normalized = normalizeStoreUrl(raw);
  const url = new URL(normalized);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    throw new Error("Endereço de loja não permitido.");
  }
  if (net.isIP(host)) {
    if ((net.isIP(host) === 4 && privateIpv4(host)) || (net.isIP(host) === 6 && privateIpv6(host))) {
      throw new Error("Endereço de loja privado não permitido.");
    }
  } else {
    const addresses = await dns.lookup(host, { all: true, verbatim: true });
    if (!addresses.length) throw new Error("Não foi possível resolver o domínio da loja.");
    for (const item of addresses) {
      if ((item.family === 4 && privateIpv4(item.address)) || (item.family === 6 && privateIpv6(item.address))) {
        throw new Error("O domínio da loja aponta para uma rede privada e não pode ser conectado.");
      }
    }
  }
  return normalized;
}

async function safeFetch(rawUrl, options = {}) {
  const validateRequest=async value=>{
    await assertPublicHttpsUrl(value);
    const url=new URL(value);url.hash="";
    return url.href;
  };
  let current = await validateRequest(rawUrl);
  const origin=new URL(current).origin;
  for (let redirect = 0; redirect < 4; redirect++) {
    const response = await fetch(current, {
      ...options,
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeout || 30000)
    });
    if (![301,302,303,307,308].includes(response.status)) return response;
    const location = response.headers.get("location");
    if (!location) return response;
    const next=new URL(location,current);
    if(next.origin!==origin){
      await response.body?.cancel();
      throw new Error("A loja redirecionou para outro domínio. Cadastre o endereço final da loja.");
    }
    await response.body?.cancel();
    current = await validateRequest(next.href);
  }
  throw new Error("A loja retornou redirecionamentos demais.");
}

function metaValue(order, keys) {
  const map = new Map((Array.isArray(order?.meta_data) ? order.meta_data : []).map(x => [String(x?.key || "").toLowerCase(), x?.value]));
  for (const key of keys) {
    const value = map.get(String(key).toLowerCase());
    if (value != null && String(value).trim()) return String(value).trim();
  }
  return "";
}

function firstNonEmpty(...values) {
  return values.find(v => v != null && String(v).trim() !== "") ?? "";
}

function fullName(obj = {}) {
  return [obj.first_name, obj.last_name].filter(Boolean).join(" ").trim();
}

function normalizeWooOrder(order, sender = {}) {
  const shipping = order?.shipping && Object.values(order.shipping).some(Boolean) ? order.shipping : (order?.billing || {});
  const billing = order?.billing || {};
  const recipientDocument = firstNonEmpty(
    shipping.cpf, shipping.cnpj, billing.cpf, billing.cnpj,
    metaValue(order, ["_shipping_cpf","shipping_cpf","_billing_cpf","billing_cpf","cpf","_shipping_cnpj","shipping_cnpj","_billing_cnpj","billing_cnpj","cnpj"])
  );
  const recipientNumber = firstNonEmpty(
    shipping.number,
    metaValue(order, ["_shipping_number","shipping_number","_billing_number","billing_number","numero","number"])
  );
  const recipientNeighborhood = firstNonEmpty(
    shipping.neighborhood,
    metaValue(order, ["_shipping_neighborhood","shipping_neighborhood","_billing_neighborhood","billing_neighborhood","bairro","neighborhood"])
  );
  const items = (Array.isArray(order?.line_items) ? order.line_items : []).map(item => {
    const qty = Math.max(1, Number(item.quantity || 1));
    const subtotal = Number(item.subtotal ?? item.total ?? item.price ?? 0);
    const unitValue = Number(item.price ?? (Number.isFinite(subtotal) ? subtotal / qty : 0));
    return {
      description: String(item.name || item.sku || "Produto"),
      quantity: qty,
      value: Number.isFinite(unitValue) ? Math.max(0, unitValue) : 0,
      sku: String(item.sku || "")
    };
  });
  const declaredValue = items.reduce((sum, item) => sum + Number(item.value || 0) * Number(item.quantity || 1), 0);

  return {
    sender: sender || {},
    recipient: {
      name: fullName(shipping) || fullName(billing),
      document: recipientDocument,
      phone: firstNonEmpty(billing.phone, shipping.phone),
      email: firstNonEmpty(billing.email, shipping.email),
      cep: firstNonEmpty(shipping.postcode, billing.postcode),
      address: firstNonEmpty(shipping.address_1, billing.address_1),
      number: recipientNumber,
      neighborhood: recipientNeighborhood,
      complement: firstNonEmpty(shipping.address_2, billing.address_2),
      city: firstNonEmpty(shipping.city, billing.city),
      state: firstNonEmpty(shipping.state, billing.state)
    },
    package: {
      weightKg: 0,
      length: 0,
      width: 0,
      height: 0,
      declaredValue: Math.round((declaredValue + Number.EPSILON) * 100) / 100
    },
    items,
    invoiceNumber: firstNonEmpty(
      metaValue(order, ["nfe_chave","_nfe_chave","invoice_key","invoice_number","numero_nfe"]),
      ""
    ),
    source: {
      platform: "WOOCOMMERCE",
      orderId: String(order?.id || ""),
      orderNumber: String(order?.number || order?.id || ""),
      // Historical checkout charge only. Never authorizes a shipment or wallet debit.
      postalCheckout: (Array.isArray(order?.shipping_lines)?order.shipping_lines:[])
        .filter(line=>line.method_id==="postal_servicos").map(line=>({
          label:String(line.method_title||"Postal Serviços").slice(0,200),
          currency:String(order?.currency||"").slice(0,3),
          chargedAmount:Number.isFinite(Number(line.total))?Number(line.total):null,
          chargedTax:Number.isFinite(Number(line.total_tax))?Number(line.total_tax):null,
          rateId:String(metaValue(line,["_postal_rate_id"])||"").slice(0,24)
        })),
      status: String(order?.status || ""),
      createdAt: order?.date_created_gmt || order?.date_created || null
    }
  };
}

async function fetchWooOrders({ storeUrl, consumerKey, consumerSecret, perPage = 100, status = "processing" }) {
  const base = await assertPublicHttpsUrl(storeUrl);
  const url = new URL(base + "/wp-json/wc/v3/orders");
  url.searchParams.set("status", status);
  url.searchParams.set("per_page", String(Math.max(1, Math.min(100, Number(perPage) || 100))));
  url.searchParams.set("orderby", "date");
  url.searchParams.set("order", "desc");

  const auth = Buffer.from(String(consumerKey) + ":" + String(consumerSecret)).toString("base64");
  const response = await safeFetch(url.toString(), {
    method: "GET",
    headers: {
      "accept": "application/json",
      "authorization": "Basic " + auth,
      "user-agent": "PostalBalcao/1.9 (WooCommerce connector)"
    },
    timeout: 30000
  });

  let body;
  try { body = await response.json(); } catch { body = null; }
  if (!response.ok) {
    const message = body?.message || body?.data?.message || ("WooCommerce respondeu HTTP " + response.status + ".");
    const error = new Error(String(message));
    error.status = response.status;
    throw error;
  }
  if (!Array.isArray(body)) throw new Error("Resposta inesperada do WooCommerce.");
  return body;
}


const NUVEMSHOP_API_BASE = "https://api.nuvemshop.com.br/v1";
const NUVEMSHOP_AUTH_BASE = "https://www.nuvemshop.com.br/apps";

function buildNuvemshopAuthorizationUrl({ appId, state }) {
  if(!String(appId||"").trim()) throw new Error("NUVEMSHOP_APP_ID não configurado.");
  const url=new URL(NUVEMSHOP_AUTH_BASE+"/"+encodeURIComponent(String(appId).trim())+"/authorize");
  url.searchParams.set("state",String(state||""));
  return url.toString();
}

async function exchangeNuvemshopCode({ appId, clientSecret, code }) {
  if(!appId||!clientSecret||!code) throw new Error("Credenciais OAuth Nuvemshop incompletas.");
  const response=await fetch("https://www.nuvemshop.com.br/apps/authorize/token",{
    method:"POST",
    headers:{"accept":"application/json","content-type":"application/json","user-agent":"PostalBalcao/1.9"},
    body:JSON.stringify({
      client_id:String(appId),
      client_secret:String(clientSecret),
      grant_type:"authorization_code",
      code:String(code)
    }),
    signal:AbortSignal.timeout(30000)
  });
  let body; try{body=await response.json();}catch{body=null;}
  if(!response.ok || !body?.access_token || !body?.user_id){
    const error=new Error(String(body?.message||body?.error_description||body?.error||"Nuvemshop recusou a autorização."));
    error.status=response.status; throw error;
  }
  return {
    accessToken:String(body.access_token),
    storeId:String(body.user_id),
    scope:String(body.scope||"")
  };
}

function normalizeNuvemshopOrder(order, sender = {}) {
  const shipping=firstObject(order?.shipping_address,order?.shipping);
  const customer=firstObject(order?.customer);
  const rawProducts=Array.isArray(order?.products)?order.products:[];
  const items=rawProducts.map(item=>{
    const qty=Math.max(1,Number(item.quantity||1));
    const unit=Number(item.price ?? item.price_customer ?? item.original_price ?? 0);
    return {
      description:String(item.name||item.variant_name||item.sku||"Produto"),
      quantity:qty,
      value:Number.isFinite(unit)?Math.max(0,unit):0,
      sku:String(item.sku||"")
    };
  });
  const declaredValue=items.reduce((sum,item)=>sum+Number(item.value||0)*Number(item.quantity||1),0);
  const phone=firstNonEmpty(shipping.phone,customer.phone,order.contact_phone,"");
  const email=firstNonEmpty(customer.email,order.contact_email,"");
  const name=firstNonEmpty(shipping.name,customer.name,[customer.first_name,customer.last_name].filter(Boolean).join(" "));
  const document=firstNonEmpty(shipping.identification,customer.identification,customer.document,order.customer_document,"");
  return {
    sender:sender||{},
    recipient:{
      name:String(name||""),
      document:String(document||""),
      phone:String(phone||""),
      email:String(email||""),
      cep:String(firstNonEmpty(shipping.zipcode,shipping.zip_code,shipping.postal_code,"")),
      address:String(firstNonEmpty(shipping.address,shipping.street,"")),
      number:String(firstNonEmpty(shipping.number,"")),
      neighborhood:String(firstNonEmpty(shipping.locality,shipping.neighborhood,"")),
      complement:String(firstNonEmpty(shipping.floor,shipping.complement,"")),
      city:String(firstNonEmpty(shipping.city,"")),
      state:String(firstNonEmpty(shipping.province,shipping.state,""))
    },
    package:{
      weightKg:Number(order.weight||0)||0,
      length:0,width:0,height:0,
      declaredValue:Math.round((declaredValue+Number.EPSILON)*100)/100
    },
    items,
    invoiceNumber:String(firstNonEmpty(order.invoice?.key,order.invoice_number,"")),
    source:{
      platform:"NUVEMSHOP",
      orderId:String(order.id||""),
      orderNumber:String(order.number||order.id||""),
      status:String(order.status||""),
      paymentStatus:String(order.payment_status||""),
      shippingStatus:String(order.shipping_status||""),
      createdAt:order.created_at||null
    }
  };
}

async function fetchNuvemshopOrders({ storeId, accessToken, appId, perPage=50 }) {
  if(!storeId||!accessToken) throw new Error("Conexão Nuvemshop incompleta.");
  const url=new URL(NUVEMSHOP_API_BASE+"/"+encodeURIComponent(String(storeId))+"/orders");
  url.searchParams.set("status","open");
  url.searchParams.set("per_page",String(Math.max(1,Math.min(100,Number(perPage)||50))));
  const response=await fetch(url.toString(),{
    method:"GET",
    headers:{
      "accept":"application/json",
      "content-type":"application/json",
      "authorization":"Bearer "+String(accessToken),
      "user-agent":"Postal Balcao ("+String(appId||"postal-balcao")+")"
    },
    signal:AbortSignal.timeout(30000)
  });
  let body; try{body=await response.json();}catch{body=null;}
  if(!response.ok){
    const error=new Error(String(body?.message||body?.description||body?.error||("Nuvemshop respondeu HTTP "+response.status+".")));
    error.status=response.status; throw error;
  }
  if(!Array.isArray(body)) throw new Error("Resposta inesperada da Nuvemshop.");
  return body.filter(order=>String(order?.payment_status||"").toLowerCase()==="paid" && String(order?.status||"").toLowerCase()!=="cancelled");
}

const LOJA_INTEGRADA_API_BASE = "https://api.awsli.com.br/v1";

function firstObject(...values) {
  return values.find(v => v && typeof v === "object" && !Array.isArray(v)) || {};
}

function normalizeLiMoney(value) {
  if (typeof value === "number") return value;
  const raw=String(value??"").trim().replace(/\s/g,"");
  if (/^\d{1,3}(\.\d{3})*,\d+$/.test(raw)) return Number(raw.replace(/\./g,"").replace(",","."));
  if (/^\d+,\d+$/.test(raw)) return Number(raw.replace(",","."));
  const n=Number(raw.replace(/[^\d.-]/g,""));
  return Number.isFinite(n)?n:0;
}

function normalizeLojaIntegradaOrder(order, sender = {}) {
  const cliente=firstObject(order?.cliente, order?.customer);
  const endereco=firstObject(order?.endereco_entrega, order?.shipping_address, order?.endereco);
  const situacao=firstObject(order?.situacao);
  const rawItems=Array.isArray(order?.itens) ? order.itens : (Array.isArray(order?.items) ? order.items : []);
  const items=rawItems.map(item=>{
    const qty=Math.max(1,Number(item.quantidade ?? item.quantity ?? 1));
    const unit=normalizeLiMoney(item.preco_venda ?? item.preco ?? item.valor ?? item.price ?? 0);
    return {
      description:String(item.nome ?? item.name ?? item.sku ?? "Produto"),
      quantity:qty,
      value:Math.max(0,unit),
      sku:String(item.sku ?? item.codigo ?? "")
    };
  });

  const document=firstNonEmpty(
    cliente.cpf, cliente.cnpj, order.cliente_cpf, order.cliente_cnpj,
    endereco.cpf, endereco.cnpj
  );
  const recipientName=firstNonEmpty(
    endereco.nome, endereco.razao_social, order.endereco_entrega_razao_social,
    cliente.nome, cliente.razao_social,
    [cliente.nome,cliente.sobrenome].filter(Boolean).join(" ")
  );
  const approved=Boolean(situacao.aprovado ?? order.situacao_aprovado ?? order.aprovado);
  const canceled=Boolean(situacao.cancelado ?? order.situacao_cancelado ?? order.cancelado);
  const declaredValue=items.length
    ? items.reduce((sum,item)=>sum+Number(item.value||0)*Number(item.quantity||1),0)
    : normalizeLiMoney(order.valor_subtotal ?? order.subtotal ?? order.valor_total ?? 0);

  return {
    sender:sender||{},
    recipient:{
      name:String(recipientName||""),
      document:String(document||""),
      phone:String(firstNonEmpty(cliente.telefone_celular,cliente.telefone_principal,cliente.telefone,order.cliente_telefone,"")),
      email:String(firstNonEmpty(cliente.email,order.cliente_email,"")),
      cep:String(firstNonEmpty(endereco.cep,order.endereco_entrega_cep,"")),
      address:String(firstNonEmpty(endereco.endereco,endereco.logradouro,order.endereco_entrega_endereco,"")),
      number:String(firstNonEmpty(endereco.numero,order.endereco_entrega_numero,"")),
      neighborhood:String(firstNonEmpty(endereco.bairro,order.endereco_entrega_bairro,"")),
      complement:String(firstNonEmpty(endereco.complemento,order.endereco_entrega_complemento,"")),
      city:String(firstNonEmpty(endereco.cidade?.nome,endereco.cidade,order.endereco_entrega_cidade,"")),
      state:String(firstNonEmpty(endereco.estado?.sigla,endereco.estado,order.endereco_entrega_estado,""))
    },
    package:{
      weightKg:Number(order.peso_real ?? order.peso ?? 0)||0,
      length:0,width:0,height:0,
      declaredValue:Math.round((declaredValue+Number.EPSILON)*100)/100
    },
    items,
    invoiceNumber:String(firstNonEmpty(order.nota_fiscal?.chave,order.nfe_chave,order.chave_nfe,"")),
    source:{
      platform:"LOJA_INTEGRADA",
      orderId:String(order.id ?? order.numero ?? ""),
      orderNumber:String(order.numero ?? order.id ?? ""),
      status:String(situacao.nome ?? order.situacao_nome ?? order.status ?? ""),
      approved,canceled,
      createdAt:order.data_criacao ?? order.created_at ?? null
    }
  };
}

async function fetchLojaIntegradaOrders({ personalToken, limit = 50 }) {
  const url=new URL(LOJA_INTEGRADA_API_BASE+"/pedido");
  url.searchParams.set("limit",String(Math.max(1,Math.min(100,Number(limit)||50))));
  const response=await safeFetch(url.toString(),{
    method:"GET",
    headers:{
      "accept":"application/json",
      "authorization":"Basic "+String(personalToken||"").trim(),
      "user-agent":"PostalBalcao/1.9 (Loja Integrada connector)"
    },
    timeout:30000
  });
  let body;
  try{body=await response.json();}catch{body=null;}
  if(!response.ok){
    const msg=body?.message||body?.error||body?.detail||("Loja Integrada respondeu HTTP "+response.status+".");
    const error=new Error(String(msg)); error.status=response.status; throw error;
  }
  const rows=Array.isArray(body)?body:(Array.isArray(body?.objects)?body.objects:(Array.isArray(body?.data)?body.data:[]));
  if(!Array.isArray(rows)) throw new Error("Resposta inesperada da Loja Integrada.");
  return rows;
}

function buildWooAuthorizationUrl({ storeUrl, connectionState, appPublicUrl }) {
  const base = normalizeStoreUrl(storeUrl);
  const publicUrl = String(appPublicUrl || "").replace(/\/$/, "");
  if (!publicUrl.startsWith("https://")) throw new Error("APP_PUBLIC_URL precisa usar HTTPS.");
  const url = new URL(base + "/wc-auth/v1/authorize");
  url.searchParams.set("app_name", "Postal Balcao");
  url.searchParams.set("scope", "read");
  url.searchParams.set("user_id", connectionState);
  url.searchParams.set("return_url", publicUrl + "/cliente?integration=woocommerce");
  url.searchParams.set("callback_url", publicUrl + "/api/integrations/woocommerce/callback");
  return url.toString();
}

// Shopify exige o domínio permanente myshopify.com na API Admin e no OAuth.
// Domínios personalizados, IPs e URLs com caminhos não são aceitos.
function normalizeShopifyShop(raw) {
  let value = String(raw || "").trim().toLowerCase();
  if (!value) throw new Error("Informe o domínio da Shopify (ex.: minha-loja.myshopify.com).");
  if (!/^https?:\/\//.test(value)) value = "https://" + value;
  let url;
  try { url = new URL(value); } catch { throw new Error("Domínio Shopify inválido."); }
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/.test(url.hostname)) {
    throw new Error("Use apenas o domínio seguro da loja, como minha-loja.myshopify.com.");
  }
  return url.hostname;
}

function buildShopifyAuthorizationUrl({ shop, clientId, state, redirectUri }) {
  const domain = normalizeShopifyShop(shop);
  const callback = new URL(String(redirectUri || ""));
  if (callback.protocol !== "https:" || !callback.hostname || callback.username || callback.password) {
    throw new Error("Configure APP_PUBLIC_URL com HTTPS antes de conectar a Shopify.");
  }
  if (!clientId || !state) throw new Error("Aplicativo Shopify não configurado.");
  const url = new URL(`https://${domain}/admin/oauth/authorize`);
  url.searchParams.set("client_id", String(clientId));
  url.searchParams.set("scope", "read_orders");
  url.searchParams.set("redirect_uri", callback.toString());
  url.searchParams.set("state", String(state));
  return url.toString();
}

function verifyShopifyCallbackHmac(params, clientSecret) {
  const value = params && typeof params === "object" ? params : {};
  const signature = value.hmac;
  if (!clientSecret || typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const keys = Object.keys(value).filter(k => k !== "hmac").sort();
  if (keys.some(k => typeof value[k] !== "string")) return false;
  const message = keys.map(k => `${k}=${value[k]}`).join("&");
  const expected = crypto.createHmac("sha256", String(clientSecret)).update(message).digest("hex");
  return crypto.timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(expected, "hex"));
}

function normalizeShopifyToken(body) {
  if (!body || typeof body.access_token !== "string" || !body.access_token ||
      !body.refresh_token || !Number.isFinite(Number(body.expires_in)) || Number(body.expires_in) <= 0) {
    throw new Error("Shopify não retornou credenciais offline renováveis. Tente autorizar novamente.");
  }
  const now = Date.now();
  return {
    accessToken: body.access_token,
    refreshToken: String(body.refresh_token),
    scope: String(body.scope || ""),
    expiresAt: new Date(now + Number(body.expires_in) * 1000).toISOString(),
    refreshExpiresAt: Number(body.refresh_token_expires_in) > 0
      ? new Date(now + Number(body.refresh_token_expires_in) * 1000).toISOString() : null
  };
}

async function shopifyTokenRequest({ shop, clientId, clientSecret, params }) {
  const domain = normalizeShopifyShop(shop);
  if (!clientId || !clientSecret) throw new Error("Credenciais do aplicativo Shopify ausentes.");
  const body = new URLSearchParams({client_id:String(clientId),client_secret:String(clientSecret),...params});
  const response = await fetch(`https://${domain}/admin/oauth/access_token`, {
    method: "POST",
    headers: {"content-type":"application/x-www-form-urlencoded",accept:"application/json"},
    body: body.toString(),
    redirect:"error",
    signal: AbortSignal.timeout(30000)
  });
  let payload;
  try { payload = await response.json(); } catch { payload = null; }
  if (!response.ok) {
    const error = new Error(String(payload?.error_description || payload?.error || `Shopify respondeu HTTP ${response.status}.`));
    error.status = response.status;
    throw error;
  }
  return normalizeShopifyToken(payload);
}

async function exchangeShopifyCode({ shop, clientId, clientSecret, code }) {
  if (!String(code || "").trim()) throw new Error("Código de autorização Shopify ausente.");
  return shopifyTokenRequest({shop,clientId,clientSecret,params:{code:String(code),expiring:"1"}});
}

async function refreshShopifyToken({ shop, clientId, clientSecret, refreshToken }) {
  if (!refreshToken) throw new Error("Token de renovação Shopify ausente. Reconecte a loja.");
  return shopifyTokenRequest({shop,clientId,clientSecret,params:{grant_type:"refresh_token",refresh_token:String(refreshToken)}});
}

function normalizeShopifyOrder(order, sender = {}) {
  const address = order?.shippingAddress || {};
  const rawItems = order?.lineItems?.edges || [];
  const items = rawItems.map(edge => {
    const item = edge?.node || {};
    const quantity = Math.max(1, Number(item.quantity || 1));
    const value = Number(item.originalUnitPriceSet?.shopMoney?.amount ?? 0);
    return {description:String(item.name || item.sku || "Produto"),quantity,
      value:Number.isFinite(value) ? Math.max(0,value) : 0,sku:String(item.sku || "")};
  });
  const subtotal = Number(order?.subtotalPriceSet?.shopMoney?.amount ?? 0);
  const declaredValue = Number.isFinite(subtotal) && subtotal > 0
    ? subtotal : items.reduce((sum,item) => sum + item.quantity * item.value, 0);
  return {
    sender:sender || {},
    recipient:{
      name:String(firstNonEmpty(address.name,[address.firstName,address.lastName].filter(Boolean).join(" "),"")),
      document:"", // Shopify protege CPF/CNPJ: solicitar ao cliente na preparação da postagem.
      phone:String(firstNonEmpty(address.phone,order?.phone,"")),
      email:String(firstNonEmpty(order?.email,"")),
      cep:String(firstNonEmpty(address.zip,"")),
      address:String(firstNonEmpty(address.address1,"")),
      number:"", // Confirmar o número: a Shopify não o fornece separadamente.
      neighborhood:"",
      complement:String(firstNonEmpty(address.address2,"")),
      city:String(firstNonEmpty(address.city,"")),
      state:String(firstNonEmpty(address.provinceCode,""))
    },
    package:{weightKg:0,length:0,width:0,height:0,declaredValue:Math.round((declaredValue+Number.EPSILON)*100)/100},
    items,
    invoiceNumber:"",
    source:{platform:"SHOPIFY",orderId:String(order?.id || ""),orderNumber:String(order?.name || order?.id || ""),
      status:String(order?.displayFulfillmentStatus || ""),paymentStatus:String(order?.displayFinancialStatus || ""),
      createdAt:order?.createdAt || null}
  };
}

const SHOPIFY_ORDERS_QUERY = `query PostalOrders($cursor: String) {
  orders(first: 25, after: $cursor, sortKey: CREATED_AT, reverse: true,
         query: "financial_status:paid fulfillment_status:unfulfilled") {
    pageInfo { hasNextPage endCursor }
    edges { node {
      id name createdAt cancelledAt displayFinancialStatus displayFulfillmentStatus email phone
      subtotalPriceSet { shopMoney { amount currencyCode } }
      shippingAddress { name firstName lastName address1 address2 city provinceCode zip phone }
      lineItems(first: 20) { edges { node {
        name quantity sku originalUnitPriceSet { shopMoney { amount } }
      } } }
    } }
  }
}`;

async function fetchShopifyOrders({ shop, accessToken, apiVersion = "2026-10", maxPages = 4 }) {
  const domain = normalizeShopifyShop(shop);
  if (!accessToken) throw new Error("Autorização Shopify incompleta.");
  if (!/^20\d{2}-(01|04|07|10)$/.test(apiVersion)) throw new Error("Versão da API Shopify inválida.");
  const pages = Math.max(1,Math.min(10,Number(maxPages) || 4));
  const result = [];
  let cursor = null;
  for (let page = 0; page < pages; page++) {
    const response = await fetch(`https://${domain}/admin/api/${apiVersion}/graphql.json`,{
      method:"POST",
      headers:{"content-type":"application/json",accept:"application/json","x-shopify-access-token":String(accessToken)},
      body:JSON.stringify({query:SHOPIFY_ORDERS_QUERY,variables:{cursor}}),
      redirect:"error",
      signal:AbortSignal.timeout(30000)
    });
    let body;
    try { body = await response.json(); } catch { body = null; }
    if (!response.ok || (Array.isArray(body?.errors) && body.errors.length)) {
      const message = body?.errors?.[0]?.message || body?.message || `Shopify respondeu HTTP ${response.status}.`;
      const error = new Error(String(message));
      error.status = response.status;
      throw error;
    }
    const orders = body?.data?.orders;
    if (!orders || !Array.isArray(orders.edges)) throw new Error("Resposta inesperada de pedidos da Shopify.");
    for (const edge of orders.edges) {
      const order = edge?.node;
      if (order && !order.cancelledAt && order.displayFinancialStatus === "PAID" &&
          order.displayFulfillmentStatus === "UNFULFILLED") result.push(order);
    }
    if (!orders.pageInfo?.hasNextPage || !orders.pageInfo?.endCursor || orders.pageInfo.endCursor === cursor) break;
    cursor = orders.pageInfo.endCursor;
  }
  return result;
}

module.exports = {
  encryptCredentials,
  decryptCredentials,
  normalizeStoreUrl,
  assertPublicHttpsUrl,
  normalizeWooOrder,
  fetchWooOrders,
  buildWooAuthorizationUrl,
  normalizeLojaIntegradaOrder,
  fetchLojaIntegradaOrders,
  buildNuvemshopAuthorizationUrl,
  exchangeNuvemshopCode,
  normalizeNuvemshopOrder,
  fetchNuvemshopOrders,
  normalizeShopifyShop,
  buildShopifyAuthorizationUrl,
  verifyShopifyCallbackHmac,
  exchangeShopifyCode,
  refreshShopifyToken,
  normalizeShopifyOrder,
  fetchShopifyOrders
};
