"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {quoteBody,whiteLabelVolume,normalizeDeclaredValue}=require("../provider_quote");
const {packageItem}=require("../white_label_postings");
const {sellPriceFromCost}=require("../quote_pricing");
const args={origin:"78740022",destination:"66113000",weight:1000,width:20,height:20,length:20,declaredValue:100};
const box={weightGrams:1000,width:20,height:20,length:20,declaredValue:100};
const body=v=>quoteBody(args.origin,args.destination,v);

test("MF Express e Balcão enviam os mesmos R$ 100 por caixa em reais",()=>{
 assert.equal(body(whiteLabelVolume(args)),body(box));
 assert.deepEqual(JSON.parse(body(box)),{type:"box",weight:1000,width:20,height:20,length:20,
  cep_from:args.origin,cep_to:args.destination,addr_from_cep:args.origin,addr_to_cep:args.destination,extra_declared_value:100});
 assert.deepEqual(sellPriceFromCost(48.17,.2,.12),{salePrice:70.84,partnerCommission:14.17,postalMargin:8.5});
});
test("a chave do cache distingue valores por volume até o centavo",()=>{
 const keys=[0,33.33,33.34,33.33].map(declaredValue=>body({...box,declaredValue}));
 assert.equal(new Set(keys).size,3);
 assert.equal(keys[1],keys[3]);
 assert.ok(!("extra_declared_value" in JSON.parse(keys[0])));
 assert.equal(keys.reduce((s,k)=>s+Math.round((JSON.parse(k).extra_declared_value||0)*100),0),10000);
});
test("rejeita valores inválidos sem convertê-los em cotação sem adicional",()=>{
 for(const input of [-1,"abc",NaN,Infinity,0.001,true,{}])assert.throws(()=>normalizeDeclaredValue(input),/declarado/);
 assert.equal(normalizeDeclaredValue("10.20"),10.2);
});
test("carrinho mantém valor da cotação nova com NF ou declaração, preserva pedidos anteriores",()=>{
 for(const invoice of [null,"123"]){
  const s={args,invoice,rate:{},sender:{},recipient:{},items:[{description:"Caixa",quantity:1,value:100}]};
  assert.ok(!("extra_declared_value" in packageItem(s)));
  const item=packageItem({...s,quotedDeclaredValue:true});
  assert.equal(item.extra_declared_value,100);
  if(invoice)assert.equal(item.receipt,invoice);
  else assert.deepEqual(item.declaration,s.items);
 }
});
