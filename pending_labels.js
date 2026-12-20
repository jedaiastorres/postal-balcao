"use strict";
const {PDFDocument}=require("pdf-lib");

async function collectLabels(shipment,count,read){
  if(shipment.providerPaid===false||!shipment.cartId||shipment.volumes?.length!==count||
     /cancel|refund|unpaid|aguardando pagamento/i.test(shipment.providerStatus||""))return null;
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
module.exports={collectLabels,eligible,available};
