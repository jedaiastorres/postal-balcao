"use strict";
function confirmedCheckout(order,result){
 const p=result?.data?.[0];
 if(!p?.id||result.hasMore||result.data.length!==1||p.deleted||p.refunds?.length||p.chargeback||
    !order.payment_checkout_id||p.checkoutSession!==order.payment_checkout_id||
    (p.externalReference&&p.externalReference!==order.id)||!(Number(order.payment_amount)>0)||
    Math.round(Number(p.value)*100)!==Math.round(Number(order.payment_amount)*100))return false;
 if(order.payment_method==="CARTAO")return p.billingType==="CREDIT_CARD"&&["RECEIVED","CONFIRMED"].includes(p.status);
 return ["PIX","DINHEIRO"].includes(order.payment_method)&&p.billingType==="PIX"&&p.status==="RECEIVED";
}
function paidState(obj){
 const flag=obj?.paid??obj?.is_paid;
 if([true,1,"1","true","paid"].includes(flag))return true;
 if([false,0,"0","false","unpaid"].includes(flag))return false;
 const status=String(obj?.payment_status||obj?.payment?.status||"").toLowerCase();
 if(["paid","pago","settled"].includes(status))return true;
 if(["unpaid","awaiting_payment","pending"].includes(status))return false;
 return null;
}
function cartPayment(cart,packages){
 const states=packages.map(paidState);
 if(states.includes(false)||paidState(cart)===false)return false;
 if(paidState(cart)===true||states.length&&states.every(s=>s===true))return true;
 return null;
}
async function enrichCart(cart,expected,provider,mcp=require("./provider_mcp").reconcilePackage){
 if(!cart?.id||String(cart.id)!==String(expected))throw Error("Carrinho divergente.");
 const packages=cart.packages||cart.package;
 if(!Array.isArray(packages))return cart;
 for(const pkg of packages){
   if(pkg.cart_id!=null&&String(pkg.cart_id)!==String(expected))throw Error("Pacote de outro carrinho.");
   if(!/^\d+$/.test(String(pkg.id))||paidState(pkg)!==null||pkg.postal_service_track)continue;
   try {
     const result=await provider("/package/"+pkg.id,{method:"GET",timeout:9000});
     const data=result.data?.data??result.data;
     const d=data?.package||data;
     if(!d||String(d.id??d.package_id)!==String(pkg.id)||d.cart_id!=null&&String(d.cart_id)!==String(expected))continue;
     for(const key of ["paid","is_paid","payment_status","postal_service_track","tracking_code","api_print_url","api_print_url_a6","api_declaration_url","postal_status"])
       if(d[key]!=null&&d[key]!=="")pkg[key]=d[key];
   }catch(e){console.warn("POSTAL_PACKAGE_PENDING",Number(e.status)||0);}
   // The cart and package were returned by the existing authenticated store API.
   // MCP is read-only fallback, and never overrides an explicit API state.
   if(paidState(pkg)===null&&typeof mcp==="function"){
     try{const observed=await mcp(pkg);if(typeof observed?.paid==="boolean")pkg.paid=observed.paid;}catch{}
   }
 }
 return cart;
}
module.exports={cartPayment,confirmedCheckout,enrichCart};

function declarationUrls(order){
 if(!order||order.invoice_number||order.package_data?.fiscalDocument?.key||order.is_simulation||
    order.payment_status!=="PAID"||order.status!=="LABEL_AVAILABLE"||order.package_data?.carrierMode==="POSTAL_OWN")return [];
 const count=Number(order.package_count||1);
 const urls=(order.shipment_volumes||[]).map(v=>v.declarationUrl);
 if(count===1&&order.declaration_url)return [order.declaration_url];
 return urls.length===count&&urls.every(Boolean)&&new Set(urls).size===count?urls:[];
}
module.exports.declarationUrls=declarationUrls;
