"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {PGlite}=require("@electric-sql/pglite");
const {randomUUID}=require("node:crypto");
const fs=require("node:fs");
const activation=require("../white_label_activation");
const {whiteLabelCarrierDTO}=require("../white_label");
const {publicBrand}=require("../white_label_tenant");
const collections=require("../white_label_collection_db");

test("habilitação por transportadora preserva dados antigos, não libera financeiro nem emissão",async()=>{
  const pg=new PGlite();
  try{
    await pg.exec("CREATE TABLE white_label_carriers(id UUID PRIMARY KEY,status TEXT NOT NULL DEFAULT 'DRAFT',brand_name TEXT,asaas_wallet_id TEXT,updated_at TIMESTAMPTZ DEFAULT NOW());");
    const a=randomUUID(),b=randomUUID(),actor=randomUUID();
    await pg.query("INSERT INTO white_label_carriers(id,brand_name,asaas_wallet_id) VALUES($1,'A',NULL),($2,'B','wallet-existing')",[a,b]);
    // Execute exactly the additive migration from production source.
    const schema=fs.readFileSync(require.resolve("../db"),"utf8");
    const migration=schema.match(/ALTER TABLE white_label_carriers ADD COLUMN IF NOT EXISTS operational_[^;]+;/g).join("\n");
    await pg.exec(migration);await pg.exec(migration);
    const pending=(await pg.query("SELECT * FROM white_label_carriers ORDER BY brand_name")).rows;
    assert.ok(pending.every(x=>!whiteLabelCarrierDTO(x).operationalEnabled));
    const enabled=await activation.setOperational(pg,a,true,actor);
    assert.equal(enabled.brand_name,"A");
    assert.equal(enabled.operational_changed_by,actor);
    assert.ok(enabled.operational_changed_at);
    assert.deepEqual(activation.capabilities(enabled),{operationalEnabled:true,financialEnabled:false,shippingEnabled:false,paymentEnabled:false});
    const brand=publicBrand(enabled);
    assert.equal(brand.operationalEnabled,true);
    assert.equal(brand.paymentEnabled,false);
    assert.equal(brand.asaasWalletId,undefined);
    const other=(await pg.query("SELECT * FROM white_label_carriers WHERE id=$1",[b])).rows[0];
    assert.equal(other.asaas_wallet_id,"wallet-existing");
    assert.equal(other.operational_enabled,false);
    assert.equal((await activation.setOperational(pg,a,false,actor)).operational_enabled,false);
    assert.equal(await activation.setOperational(pg,randomUUID(),true,actor),null);
    await assert.rejects(()=>activation.setOperational(pg,a,"true",actor),/verdadeira ou falsa/);
  }finally{await pg.close();}
});

test("middleware bloqueia novas coletas na homologação, mesmo com carteira informada",()=>{
  let passed=0,status=0;
  const res={status(n){status=n;return this;},json(){}};
  activation.requireOperational({wl:{carrier:{asaas_wallet_id:"wallet"}}},res,()=>passed++);
  assert.equal(status,403);assert.equal(passed,0);
  activation.requireOperational({wl:{carrier:{operational_enabled:true}}},res,()=>passed++);
  assert.equal(passed,1);
});
test("persistência bloqueia coleta de tenant pausado e ponto de outra empresa",async()=>{
  const pg=new PGlite();
  try{
    const a=randomUUID(),b=randomUUID(),actor=randomUUID(),point=randomUUID();
    await pg.exec("CREATE TABLE white_label_carriers(id UUID PRIMARY KEY,operational_enabled BOOLEAN NOT NULL DEFAULT FALSE); CREATE TABLE wl_accounts(id UUID PRIMARY KEY); CREATE TABLE wl_points(id UUID PRIMARY KEY,carrier_id UUID,active BOOLEAN,UNIQUE(carrier_id,id));");
    await pg.query("INSERT INTO white_label_carriers VALUES($1,TRUE),($2,FALSE)",[a,b]);
    await pg.query("INSERT INTO wl_accounts VALUES($1)",[actor]);
    await pg.query("INSERT INTO wl_points VALUES($1,$2,TRUE)",[point,b]);
    const pool={query:(q,p)=>p?pg.query(q,p):pg.exec(q)};
    await collections.init(pool);
    const data={requestKey:randomUUID(),requesterName:"Teste",requesterPhone:"94999990000",requesterDocument:"",packageCount:1,address:{},scheduledFor:null,notes:""};
    await assert.rejects(()=>collections.createCollection(pool,b,actor,data,null),/indisponível/);
    await assert.rejects(()=>collections.createCollection(pool,a,actor,data,point),/indisponível/);
    const created=await collections.createCollection(pool,a,actor,data,null);
    assert.equal(created.created,true);
    assert.equal((await collections.listCollections(pool,b)).length,0);
    await pg.query("UPDATE white_label_carriers SET operational_enabled=FALSE WHERE id=$1",[a]);
    await assert.rejects(()=>collections.createCollection(pool,a,actor,{...data,requestKey:randomUUID()},null),/indisponível/);
    assert.equal((await collections.listCollections(pool,a)).length,1);
  }finally{await pg.close();}
});

test("checkout de autoteste na inicialização requer chave e destino sandbox",()=>{
  const source=fs.readFileSync(require.resolve("../server"),"utf8");
  assert.match(source,/if \(ASAAS_SELF_TEST_ON_BOOT && asaas.configured\(\) && asaasPixReady && env.keyEnvironment==="sandbox" && env.urlEnvironment==="sandbox"\) \{\s*try \{\s*const test=await asaas.selfTestCheckout\(\)/);
});

test("financeiro integrado exige liberação individual e operação ativa simultaneamente",()=>{
  for(const operational_enabled of [true,false])for(const posting_pix of [true,false]){
    const row={operational_enabled,posting_pix,status:"DRAFT"};
    const expected=operational_enabled&&posting_pix;
    for(const dto of [publicBrand(row),whiteLabelCarrierDTO(row)]){
      assert.equal(dto.financialEnabled,expected);
      assert.equal(dto.paymentEnabled,expected);
      assert.equal(dto.shippingEnabled,expected);
    }
  }
});
