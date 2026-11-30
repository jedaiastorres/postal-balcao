"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const map=require("../provider_service_mapping");

test("resolves the selected Azul Ecommerce service to its exact current provider name",()=>{
  const offers=[
    {postal_company_id:3,company_name:"Azul Cargo",service_name:"E-commerce",code:"AZ-ECO"},
    {postal_company_id:3,company_name:"Azul Cargo",service_name:"Expresso",code:"AZ-EXP"},
    {postal_company_id:2,company_name:"Correios",service_name:"E-commerce",code:"COR-ECO"}
  ];
  assert.equal(map.resolveServiceNameFromQuote(offers,{
    postalCompanyId:3,carrierName:"Azul E-commerce",serviceName:"ECOMMERCE",
    serviceCode:"AZ-ECO"
  }),"E-commerce");
});
test("never select another carrier's service by name",()=>{
  const offers=[
    {postal_company_id:2,company_name:"Correios",service_name:"E-commerce",code:"AZ-ECO"}
  ];
  assert.equal(map.resolveServiceNameFromQuote(offers,{
    postalCompanyId:3,carrierName:"Azul Cargo",serviceName:"ECOMMERCE",
    serviceCode:"AZ-ECO"
  }),"");
});
test("do not switch to an arbitrary service when quote returns ambiguous same-carrier options",()=>{
  const offers=[
    {postal_company_id:3,company_name:"Azul Cargo",service_name:"Expresso",code:"AZ-EXP"},
    {postal_company_id:3,company_name:"Azul Cargo",service_name:"Econômico",code:"AZ-ECO"}
  ];
  assert.equal(map.resolveServiceNameFromQuote(offers,{
    postalCompanyId:3,carrierName:"Azul Cargo",serviceName:"outro",
    serviceCode:"UNKNOWN"
  }),"");
});

test("does not replace contracted service even when only one different service remains",()=>{
  const offers=[{postal_company_id:3,company_name:"Azul Cargo",service_name:"Expresso",code:"AZ-EXP"}];
  assert.equal(map.resolveServiceNameFromQuote(offers,{
    postalCompanyId:3,carrierName:"Azul E-commerce",serviceName:"ECOMMERCE",serviceCode:"AZ-ECO"
  }),"");
});

test("matches ECOMMERCE to E-commerce even without a service code",()=>{
  const offers=[
    {postal_company_id:3,company_name:"Azul Cargo",service_name:"E-commerce",code:"OTHER"},
    {postal_company_id:3,company_name:"Azul Cargo",service_name:"Expresso",code:"EXP"}
  ];
  assert.equal(map.resolveServiceNameFromQuote(offers,{
    postalCompanyId:3,carrierName:"Azul E-commerce",serviceName:"ECOMMERCE"
  }),"E-commerce");
});
