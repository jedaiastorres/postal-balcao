"use strict";
const {PDFDocument}=require("pdf-lib");

// Avoid repeatedly downloading both PDF formats when the provider demands payment.
// No payment status is inferred from HTTP 402; poll cart normally.
// The manual document endpoint intentionally does not use this cooldown.
function createPaymentRequiredBackoff({now=Date.now,delayMs=300000,maxEntries=512}={}){
  const entries=new Map();
  const key=s=>String(s.cartId);
  return {
    blocked(shipment){
      const k=key(shipment),entry=entries.get(k);
      if(!entry)return false;
      // If the upstream API newly confirms paid, retry immediately.
      if(entry.until<=now()||(!entry.paid&&shipment.providerPaid===true)){
        entries.delete(k);return false;
      }
      return true;
    },
    block(shipment){
      const k=key(shipment);
      entries.delete(k);
      while(entries.size>=maxEntries)entries.delete(entries.keys().next().value);
      entries.set(k,{until:now()+delayMs,paid:shipment.providerPaid===true});
    }
  };
}
const automaticBackoff=createPaymentRequiredBackoff();
async function collectLabels(shipment,count,read,{backoff=null}={}){
  if(shipment.providerPaid===false||!shipment.cartId||shipment.volumes?.length!==count||
     /cancel|refund|unpaid|aguardando pagamento/i.test(shipment.providerStatus||""))return null;
  if(backoff?.blocked(shipment))return null;
  const pdfs=[],seen=new Set();
  for(const v of shipment.volumes){
    const urls=[...new Set([v.labelA6Url,v.labelA4Url].filter(Boolean))];
    let found=false;
    for(const url of urls){
      if(seen.has(url))continue;
      try{
        const bytes=await read(url);
        if(bytes.subarray(0,5).toString()!=="%PDF-")continue;
        const doc=await PDFDocument.load(bytes);
        if(!doc.getPageCount())continue;
        pdfs.push(bytes);seen.add(url);
        v.pdfReady=true;v.printUrl=url;found=true;
        break;
      }catch(e){
        if(Number(e.httpStatus)===402&&backoff){
          backoff.block(shipment);
          console.info("LABEL_PAYMENT_REQUIRED",shipment.cartId);
          return null;
        }
        console.warn("LABEL_FETCH",shipment.cartId,Number(e.httpStatus)||0,e.code==="PDF_ORIGIN"?"origin":"pending");
      }
    }
    if(!found)return null;
  }
  if(!pdfs.length)return null;
  if(pdfs.length===1)return pdfs[0];
  const result=await PDFDocument.create();
  for(const bytes of pdfs){
    const doc=await PDFDocument.load(bytes);
    for(const page of await result.copyPages(doc,doc.getPageIndices()))result.addPage(page);
  }
  return Buffer.from(await result.save());
}
function eligible(o){
  return !!o && o.status==="PROVIDER_PAYMENT_PENDING"&&o.payment_status==="PAID"&&
    !o.is_simulation&&!!o.conect_cart_id&&o.package_data?.carrierMode!=="POSTAL_OWN"&&
    ["PAID_AWAITING_LABEL","AWAITING_PROVIDER_CONFIRMATION"].includes(o.provider_payment_status);
}
function available(o){
  return eligible(o)&&o.shipment_volumes?.length===Number(o.package_count||1)&&o.shipment_volumes.every(v=>v.pdfReady===true);
}
function collectLabelsBackground(shipment,count,read){
  return collectLabels(shipment,count,read,{backoff:automaticBackoff});
}
module.exports={collectLabels,collectLabelsBackground,createPaymentRequiredBackoff,eligible,available};
