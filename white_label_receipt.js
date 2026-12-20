"use strict";
const {PDFDocument,StandardFonts,rgb}=require("pdf-lib");

async function receipt(row,brand){
 const s=row.snapshot;
 const pdf=await PDFDocument.create();
 const regular=await pdf.embedFont(StandardFonts.Helvetica);
 const bold=await pdf.embedFont(StandardFonts.HelveticaBold);
 const width=80*72/25.4;
 const money=value=>"R$ "+Number(value).toFixed(2).replace(".",",");
 const lines=[];
 function add(raw,size=9,strong=false){
   const font=strong?bold:regular;
   const text=String(raw).replace(/[^\x20-\x7E\xA0-\xFF]/g," ").trim();
   let part="";
   for(const ch of text){
     if(font.widthOfTextAtSize(part+ch,size)>width-24){
       lines.push({part,font,size});
       part="";
     }
     part+=ch;
   }
   lines.push({part,font,size});
 }
 add(brand,13,true);
 add("COMPROVANTE DE PAGAMENTO",10,true);
 add(new Date(row.paid_at).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"})+" (Brasília)");
 add("Pedido "+row.id,8);
 add(s.allocation.carrier+" - "+s.allocation.name,10,true);
 add("Remetente: "+s.sender.name);
 add("Destinatário: "+s.recipient.name);
 add("CEP "+s.args.origin+"  >  "+s.args.destination);
 add("1 caixa | "+s.args.weight+" g | "+[s.args.length,s.args.width,s.args.height].join(" x ")+" cm");
 add("Valor declarado: "+money(s.args.declaredValue));
 add(s.invoice?"NF-e: "+s.invoice:"Declaração de conteúdo",8);
 add("Frete: "+money(s.rate.precoVenda));
 add("Pagamento: "+({DINHEIRO:"Dinheiro",CARTAO:"Cartão de crédito",PIX:"PIX"}[s.method]||"PIX"));
 add("Tarifa de pagamento: "+money(s.total-s.rate.precoVenda));
 add("Total pago: "+money(s.total),12,true);
 add(row.status==="ISSUED"?"Rastreio: "+row.tracking:"Etiqueta ainda não liberada",10,true);
 add("Não comprova a coleta ou a entrega da encomenda.",8);
 const height=lines.reduce((n,l)=>n+l.size+5,24);
 const page=pdf.addPage([width,height]);
 let y=height-12;
 for(const {part,font,size} of lines){
   y-=size;
   page.drawText(part,{x:12,y,size,font,color:rgb(0,0,0)});
   y-=5;
 }
 return Buffer.from(await pdf.save());
}
module.exports={receipt};
