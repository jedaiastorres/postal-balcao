"use strict";
const {confirmedCheckout}=require("./shipment_sync");
const cents=value=>Math.round(Number(value)*100);
const methods=["PIX","CARTAO","DINHEIRO"];

function amounts(s,method){
 if(!methods.includes(method))throw Object.assign(new Error("Forma de pagamento inválida."),{status:400});
 const price=cents(s.rate.precoVenda),commission=cents(s.rate.comissaoParceiro);
 const retained=method==="DINHEIRO"?cents(s.pointId?s.allocation.pointShare:s.allocation.masterShare):0;
 if(![price,commission,retained].every(Number.isSafeInteger)||retained<0||retained>commission||commission<0||commission>=price)
   throw Object.assign(new Error("Confira a divisão da comissão."),{status:409});
 return {retained:retained/100,base:(price-retained)/100,split:(commission-retained)/100};
}

function preview(s,method,asaas){
 const {base,retained}=amounts(s,method);
 const price=asaas.grossUp(base,method==="DINHEIRO"?"CASH_REMITTANCE":method);
 const gross=cents(price.grossAmount);
 if(!Number.isSafeInteger(gross)||gross<cents(base))throw new Error("Tarifa inválida.");
 return {total:(gross+cents(retained))/100,fee:(gross-cents(base))/100,checkoutTotal:gross/100};
}

function verified(p,s,checkout){
 const method=s.method??"PIX";
 if(!methods.includes(method))return false;
 const {base,retained,split}=amounts(s,method);
 const amount=(cents(s.total)-cents(retained))/100;
 if(!confirmedCheckout({id:s.id,payment_method:method,payment_amount:amount,payment_checkout_id:checkout},{data:[p]})||
    !Number.isFinite(Number(p.netValue))||cents(p.netValue)<cents(base))return false;
 const splits=p.split??[];
 if(!Array.isArray(splits))return false;
 if(!split)return splits.length===0;
 const item=splits[0];
 return splits.length===1&&item?.walletId===s.wallet&&cents(item.fixedValue)===cents(split)&&
   ["DONE","AWAITING_CREDIT"].includes(item.status);
}
module.exports={methods,amounts,preview,verified};
