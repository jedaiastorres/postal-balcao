"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {PGlite}=require("@electric-sql/pglite");
const {randomUUID:id}=require("node:crypto");
const fs=require("node:fs");
const panel=require("../white_label_panel");

test("mesmos menus, mesma ordem e mesmos atalhos do Balcão",()=>{
 const html=p=>fs.readFileSync(require.resolve("../public/"+p+".html"),"utf8");
 const labels=(s,kind)=>[...s.matchAll(new RegExp('<button [^>]*'+kind+'="[^"]+"[^>]*>.*?</button>',"g"))].map(m=>m[0].replace(/<[^>]+>/g,"").trim());
 assert.deepEqual(labels(html("white-label"),"data-tab").slice(0,10),labels(html("index"),"data-view").slice(0,10));
 for(const name of ["+ Nova cotação","Consultar dados","Importar XML","Calcular frete","Compartilhar comparação","Dar entrada no estoque","Atualizar caixa","Cadastrar e vincular"]){
   for(const page of ["index","white-label"])assert.ok(html(page).includes(name),name);
 }
});
test("estoque e caixa usam a empresa autenticada, o ponto e apenas vendas conciliadas",async t=>{
 const db=new PGlite(); t.after(()=>db.close());
 await db.exec(`CREATE TABLE white_label_carriers(id uuid PRIMARY KEY,operational_enabled boolean);
 CREATE TABLE wl_points(id uuid primary key,carrier_id uuid,name text,active boolean,unique(carrier_id,id));
 CREATE TABLE catalog_items(id uuid primary key,name text,unit_price numeric,item_type text,active boolean,track_stock boolean);
 CREATE TABLE wl_postings(carrier_id uuid,point_id uuid,paid_at timestamptz,payment_id text,status text,snapshot jsonb);`);
 await panel.init(db);await panel.init(db);
 const a=id(),b=id(),p=id(),q=id(),product=id(),actor={account:{id:id()},carrier:{id:a}};
 await db.query("INSERT INTO white_label_carriers VALUES($1,true),($2,true)",[a,b]);
 await db.query("INSERT INTO wl_points VALUES($1,$2,'A',true),($3,$4,'B',true)",[p,a,q,b]);
 await db.query("INSERT INTO catalog_items VALUES($1,'Caixa',10,'PRODUCT',true,true)",[product]);
 const entry={requestId:id(),product,point:p,quantity:"2.5"};
 await assert.rejects(panel.receive(db,actor,{...entry,point:q}));
 await panel.receive(db,actor,entry);
 await assert.rejects(panel.receive(db,actor,entry));
 assert.equal(Number((await panel.inventory(db,a,p)).products[0].quantity),2.5);
 assert.equal((await panel.inventory(db,b,p)).entries.length,0);
 assert.equal((await panel.inventory(db,a,null)).entries.length,0);
 const data={rate:{precoVenda:100},allocation:{masterShare:15,pointShare:5,carrier:"XYZ",name:"Envio"},sender:{name:"A"},recipient:{city:"Cidade"}};
 for(const [c,x,pay] of [[a,p,"pay"],[b,q,"other"],[a,p,null]]){
   await db.query("INSERT INTO wl_postings VALUES($1,$2,'2026-12-20 01:00:00+00',$3,'ISSUED',$4)",[c,x,pay,JSON.stringify(data)]);
 }
 const range={from:"2026-12-19",to:"2026-12-19"};
 const result=await panel.report(db,a,range);
 assert.equal(result.rows.length,1);
 assert.equal(result.rows[0].method,"PIX");
 assert.equal(Number(result.rows[0].gross),100);
 assert.equal(Number(result.rows[0].earnings),15);
 assert.equal((await panel.report(db,a,{...range,point:q})).rows.length,0);
 assert.equal((await panel.report(db,a,{from:"2026-12-20",to:"2026-12-20"})).rows.length,0);
});
