"use strict";
const crypto=require("node:crypto");
const {makeVisitorLimiter}=require("./public_quote");
const validId=value=>/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(String(value||""));
const digest=value=>crypto.createHash("sha256").update(value).digest("hex");

async function init(pool){
  await pool.query(`CREATE TABLE IF NOT EXISTS ecommerce_checkout_keys (
    connection_id UUID PRIMARY KEY REFERENCES ecommerce_connections(id) ON DELETE CASCADE,
    secret_hash TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
}

function ratesResponse(options){
  return {brand:"Postal Serviços",currency:"BRL",rates:options.slice(0,20).flatMap(option=>{
    const amount=Math.round(Number(option.precoVenda)*100);
    const days=Number(option.prazoEntrega);
    if(!Number.isSafeInteger(amount)||amount<=0||!Number.isInteger(days)||days<=0)return [];
    const carrier=String(option.transportadora||"").slice(0,80);
    const service=String(option.produto||"").slice(0,80);
    const id=digest([option.postalCompanyId,option.codigoServico,carrier,service].join("|")).slice(0,24);
    return [{id,name:`Postal Serviços — ${service} (${carrier})`,amount,currency:"BRL",deadlineDays:days,estimatedDeadline:Boolean(option.prazoEstimado)}];
  })};
}

function register(app,{pool,clientDb,requireAuth,requireRole,audit,quote,publicUrl}){
  const ipLimit=makeVisitorLimiter({windowMs:60000,windowLimit:120,dayLimit:20000,maxKeys:5000});
  const shopLimit=makeVisitorLimiter({windowMs:60000,windowLimit:120,dayLimit:10000,maxKeys:5000});
  let inFlight=0;
  const configurationPath="/api/client/connections/:id/checkout";
  const owned=async req=>{
    if(!validId(req.params.id))return null;
    const row=await clientDb.getConnectionById(req.params.id);
    return row&&String(row.user_id)===String(req.user.userId)&&row.platform==="WOOCOMMERCE"?row:null;
  };
  app.get(configurationPath,requireAuth,requireRole("CLIENT"),async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    try{
      const connection=await owned(req);
      if(!connection)return res.status(404).json({error:"Conexão WooCommerce não encontrada."});
      const result=await pool().query("SELECT enabled FROM ecommerce_checkout_keys WHERE connection_id=$1",[connection.id]);
      res.json({enabled:Boolean(result.rows[0]?.enabled),brand:"Postal Serviços",pilot:true});
    }catch{res.status(500).json({error:"Não foi possível consultar o frete da loja."});}
  });
  app.post(configurationPath,requireAuth,requireRole("CLIENT"),async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    try{
      const connection=await owned(req);
      if(!connection)return res.status(404).json({error:"Conexão WooCommerce não encontrada."});
      if(req.body?.enabled===false){
        await pool().query("UPDATE ecommerce_checkout_keys SET enabled=FALSE,updated_at=NOW() WHERE connection_id=$1",[connection.id]);
        await audit(req,"DISABLE_CHECKOUT","ECOMMERCE_CONNECTION",connection.id,{});
        return res.json({enabled:false});
      }
      if(connection.status!=="CONNECTED")return res.status(409).json({error:"Autorize e conecte a loja antes de configurar o checkout."});
      const account=await clientDb.getCustomerAccount(req.user.userId);
      if(!/^\d{8}$/.test(String(account?.default_sender?.cep||"").replace(/\D/g,"")))return res.status(409).json({error:"Cadastre o CEP real do remetente padrão no seu perfil."});
      const base=new URL(publicUrl());
      if(base.protocol!=="https:")return res.status(503).json({error:"Configure o endereço HTTPS da Postal."});
      const key=crypto.randomBytes(32).toString("hex");
      await pool().query(`INSERT INTO ecommerce_checkout_keys(connection_id,secret_hash,enabled) VALUES($1,$2,TRUE)
        ON CONFLICT(connection_id) DO UPDATE SET secret_hash=EXCLUDED.secret_hash,enabled=TRUE,updated_at=NOW()`,[connection.id,digest(key)]);
      await audit(req,"ROTATE_CHECKOUT_KEY","ECOMMERCE_CONNECTION",connection.id,{});
      res.json({enabled:true,key,endpoint:new URL(`/api/integrations/v1/checkout/${connection.id}/rates`,base).href,
        pluginUrl:"/downloads/postal-servicos-woocommerce.zip",message:"Chave exibida somente agora. Instale o plugin e homologue uma compra de teste antes de ativar na loja."});
    }catch{res.status(500).json({error:"Não foi possível configurar o checkout."});}
  });

  // Server-to-server only: a dedicated quote key never authorizes orders or wallet operations.
  app.post("/api/integrations/v1/checkout/:id/rates",async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    const rate=ipLimit(String(req.ip||"unknown"));
    if(!rate.ok){res.setHeader("Retry-After",String(rate.retryAfter));return res.status(429).json({error:"Limite de consultas atingido."});}
    const auth=String(req.get("authorization")||"");
    if(!validId(req.params.id)||!/^Bearer [a-f0-9]{64}$/.test(auth))return res.status(401).json({error:"Credencial inválida."});
    try{
      const {rows}=await pool().query(`SELECT k.secret_hash,c.user_id,a.default_sender
        FROM ecommerce_checkout_keys k JOIN ecommerce_connections c ON c.id=k.connection_id
        JOIN app_users u ON u.id=c.user_id JOIN customer_accounts a ON a.user_id=u.id
        WHERE k.connection_id=$1 AND k.enabled=TRUE AND c.status IN ('CONNECTED','SYNCING','SYNC_REQUESTED')
          AND c.platform='WOOCOMMERCE' AND u.active=TRUE AND u.role='CLIENT'`,[req.params.id]);
      const connection=rows[0];
      const expected=Buffer.from(connection?.secret_hash||"","hex"),actual=Buffer.from(digest(auth.slice(7)),"hex");
      if(expected.length!==actual.length||!crypto.timingSafeEqual(expected,actual))return res.status(401).json({error:"Credencial inválida ou conexão desativada."});
      const limit=shopLimit(req.params.id);
      if(!limit.ok){res.setHeader("Retry-After",String(limit.retryAfter));return res.status(429).json({error:"Limite de consultas da loja atingido."});}
      if(inFlight>=4)return res.status(503).json({error:"Cotação ocupada. Tente novamente."});
      const body=req.body||{};
      if(body.currency!=="BRL"||body.country!=="BR")return res.status(422).json({error:"Este checkout atende somente envios nacionais em BRL."});
      const cep=String(connection.default_sender?.cep||"").replace(/\D/g,"");
      if(!/^\d{8}$/.test(cep))return res.status(409).json({error:"O remetente padrão precisa de CEP válido."});
      inFlight++;
      try{
        const options=await quote({userId:connection.user_id,role:"CLIENT"},{...body,cepOrigem:cep});
        return res.json(ratesResponse(options));
      }finally{inFlight--;}
    }catch(error){
      const status=error.status===400||error.status===422?error.status:502;
      res.status(status).json({error:status===502?"Cotação Postal indisponível no momento.":error.message});
    }
  });
}
module.exports={init,register,ratesResponse};
