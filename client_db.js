const {withTransaction} = require("./database_transaction");
const crypto = require("crypto");
const core = require("./db");
const pointRules = require("./public/point_rules");

function database() {
  if (!core.pool) throw new Error("Banco de dados não configurado.");
  return core.pool;
}
function id() { return crypto.randomUUID(); }
function round2(n) { return Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100; }

async function initClientDb() {
  const db = database();

  await db.query(`
    ALTER TABLE app_users DROP CONSTRAINT IF EXISTS app_users_role_check;
    ALTER TABLE app_users DROP CONSTRAINT IF EXISTS app_users_role_check_v2;
    ALTER TABLE app_users DROP CONSTRAINT IF EXISTS app_users_role_check_v3;

    ALTER TABLE app_users
      ADD CONSTRAINT app_users_role_check_v3
      CHECK (role IN ('ADMIN','SUPERVISOR','STORE_OWNER','STORE_CLERK','OPS','CLIENT'));

    ALTER TABLE stores ADD COLUMN IF NOT EXISTS pickup_enabled BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE stores ADD COLUMN IF NOT EXISTS pickup_radius_km NUMERIC(8,2) NOT NULL DEFAULT 10;
    ALTER TABLE stores ADD COLUMN IF NOT EXISTS latitude NUMERIC(10,7);
    ALTER TABLE stores ADD COLUMN IF NOT EXISTS longitude NUMERIC(10,7);
    ALTER TABLE stores ADD COLUMN IF NOT EXISTS referral_code TEXT;
    ALTER TABLE stores ADD COLUMN IF NOT EXISTS pickup_rate NUMERIC(12,2) NOT NULL DEFAULT 3;
    ALTER TABLE stores ADD COLUMN IF NOT EXISTS dropoff_rate NUMERIC(12,2) NOT NULL DEFAULT 2;

    UPDATE stores
       SET referral_code=UPPER(code)
     WHERE referral_code IS NULL OR referral_code='';

    CREATE UNIQUE INDEX IF NOT EXISTS stores_referral_code_uidx
      ON stores(referral_code)
      WHERE referral_code IS NOT NULL;

    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS client_user_id UUID REFERENCES app_users(id) ON DELETE SET NULL;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS referral_store_id UUID REFERENCES stores(id) ON DELETE SET NULL;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS referral_commission NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS first_mile_type TEXT;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS first_mile_fee NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS package_count INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS client_bulk_row_key TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS freight_orders_client_bulk_row_uidx
      ON freight_orders(client_user_id,client_bulk_row_key)
      WHERE client_bulk_row_key IS NOT NULL;


    CREATE INDEX IF NOT EXISTS freight_orders_client_idx
      ON freight_orders(client_user_id,created_at DESC);

    CREATE TABLE IF NOT EXISTS customer_accounts (
      user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
      document TEXT,
      phone TEXT,
      company_name TEXT,
      referral_store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
      wallet_balance NUMERIC(14,2) NOT NULL DEFAULT 0,
      default_sender JSONB NOT NULL DEFAULT '{}'::jsonb,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS customer_accounts_referral_idx
      ON customer_accounts(referral_store_id,created_at DESC);

    CREATE TABLE IF NOT EXISTS wallet_transactions (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      transaction_type TEXT NOT NULL,
      amount NUMERIC(14,2) NOT NULL,
      status TEXT NOT NULL DEFAULT 'POSTED',
      description TEXT,
      external_ref TEXT,
      order_id UUID REFERENCES freight_orders(id) ON DELETE SET NULL,
      idempotency_key TEXT,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS wallet_transactions_user_idx
      ON wallet_transactions(user_id,created_at DESC);

    CREATE UNIQUE INDEX IF NOT EXISTS wallet_transactions_idempotency_uidx
      ON wallet_transactions(idempotency_key)
      WHERE idempotency_key IS NOT NULL;

    CREATE TABLE IF NOT EXISTS wallet_topups (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      amount NUMERIC(14,2) NOT NULL,
      fee NUMERIC(12,2) NOT NULL DEFAULT 0,
      total_amount NUMERIC(14,2) NOT NULL,
      payment_method TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      provider TEXT NOT NULL DEFAULT 'ASAAS',
      checkout_id TEXT,
      checkout_url TEXT,
      is_simulation BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      paid_at TIMESTAMPTZ
    );

    CREATE INDEX IF NOT EXISTS wallet_topups_user_idx
      ON wallet_topups(user_id,created_at DESC);

    CREATE UNIQUE INDEX IF NOT EXISTS wallet_topups_checkout_uidx
      ON wallet_topups(checkout_id)
      WHERE checkout_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS customer_saved_addresses (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('SENDER','RECIPIENT')),
      label TEXT NOT NULL,
      address_data JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS customer_saved_addresses_user_idx
      ON customer_saved_addresses(user_id,created_at DESC);

    CREATE TABLE IF NOT EXISTS quote_shares (
      token_hash TEXT PRIMARY KEY,
      created_by UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      quote_data JSONB NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS quote_shares_creator_idx
      ON quote_shares(created_by,created_at DESC);
    CREATE INDEX IF NOT EXISTS quote_shares_expires_idx
      ON quote_shares(expires_at);

    CREATE TABLE IF NOT EXISTS ecommerce_connections (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'CONECTENVIOS',
      display_name TEXT,
      external_store_id TEXT,
      status TEXT NOT NULL DEFAULT 'AWAITING_AUTH',
      authorization_url TEXT,
      config JSONB NOT NULL DEFAULT '{}'::jsonb,
      last_sync_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS ecommerce_connections_user_idx
      ON ecommerce_connections(user_id,created_at DESC);

    CREATE TABLE IF NOT EXISTS ecommerce_orders (
      id UUID PRIMARY KEY,
      connection_id UUID NOT NULL REFERENCES ecommerce_connections(id) ON DELETE CASCADE,
      external_order_id TEXT NOT NULL,
      customer_name TEXT,
      external_status TEXT,
      import_status TEXT NOT NULL DEFAULT 'IMPORTED',
      freight_order_id UUID REFERENCES freight_orders(id) ON DELETE SET NULL,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(connection_id,external_order_id)
    );

    CREATE TABLE IF NOT EXISTS collection_requests (
      id UUID PRIMARY KEY,
      client_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      freight_order_id UUID REFERENCES freight_orders(id) ON DELETE SET NULL,
      service_type TEXT NOT NULL CHECK (service_type IN ('PICKUP','DROPOFF')),
      status TEXT NOT NULL,
      package_count INTEGER NOT NULL DEFAULT 1,
      fee_per_package NUMERIC(12,2) NOT NULL DEFAULT 5,
      total_fee NUMERIC(12,2) NOT NULL,
      assigned_store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
      point_rate NUMERIC(12,2) NOT NULL DEFAULT 0,
      point_compensation NUMERIC(12,2) NOT NULL DEFAULT 0,
      postal_compensation NUMERIC(12,2) NOT NULL DEFAULT 0,
      address JSONB NOT NULL DEFAULT '{}'::jsonb,
      latitude NUMERIC(10,7),
      longitude NUMERIC(10,7),
      scheduled_for TIMESTAMPTZ,
      notes TEXT,
      requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      assigned_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS collection_requests_client_idx
      ON collection_requests(client_user_id,requested_at DESC);

    ALTER TABLE collection_requests ALTER COLUMN client_user_id DROP NOT NULL;
    ALTER TABLE collection_requests ADD COLUMN IF NOT EXISTS requester_name TEXT;
    ALTER TABLE collection_requests ADD COLUMN IF NOT EXISTS requester_phone TEXT;
    ALTER TABLE collection_requests ADD COLUMN IF NOT EXISTS requester_document TEXT;
    ALTER TABLE collection_requests ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES app_users(id) ON DELETE SET NULL;

    ALTER TABLE collection_requests ADD COLUMN IF NOT EXISTS request_key UUID;
    CREATE UNIQUE INDEX IF NOT EXISTS collection_request_key_uidx
      ON collection_requests(created_by_user_id,request_key) WHERE request_key IS NOT NULL;

    CREATE INDEX IF NOT EXISTS collection_requests_store_idx
      ON collection_requests(assigned_store_id,status,requested_at DESC);

    CREATE TABLE IF NOT EXISTS point_earnings (
      id UUID PRIMARY KEY,
      store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      client_user_id UUID REFERENCES app_users(id) ON DELETE SET NULL,
      earning_type TEXT NOT NULL CHECK (earning_type IN ('PICKUP','DROPOFF','REFERRAL')),
      amount NUMERIC(12,2) NOT NULL,
      status TEXT NOT NULL DEFAULT 'EARNED',
      reference_type TEXT NOT NULL,
      reference_id TEXT NOT NULL,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      paid_at TIMESTAMPTZ
    );

    ALTER TABLE point_earnings DROP CONSTRAINT IF EXISTS point_earnings_earning_type_check;
    ALTER TABLE point_earnings ADD CONSTRAINT point_earnings_earning_type_check CHECK (earning_type IN ('PICKUP','DROPOFF','REFERRAL','DELIVERY'));

    CREATE UNIQUE INDEX IF NOT EXISTS point_earnings_reference_uidx
      ON point_earnings(store_id,earning_type,reference_type,reference_id);

    CREATE INDEX IF NOT EXISTS point_earnings_store_idx
      ON point_earnings(store_id,created_at DESC);
  `);
}

async function registerPointClient({storeId,email,name,passwordHash,document,phone,defaultSender={}}) {
  const conn=await database().connect();
  try {
    await conn.query("BEGIN");
    const store=await conn.query("SELECT id FROM stores WHERE id=$1 AND active=TRUE FOR SHARE",[storeId]);
    pointRules.assert(store.rows[0],"Ponto inativo ou inexistente.",403);
    const userId=id();
    const {rows}=await conn.query(
      "INSERT INTO app_users(id,email,name,password_hash,role,active) VALUES($1,$2,$3,$4,'CLIENT',TRUE) RETURNING id,email,name",
      [userId,email,name,passwordHash]);
    await conn.query("INSERT INTO customer_accounts(user_id,document,phone,referral_store_id,default_sender) VALUES($1,$2,$3,$4,$5::jsonb)",[userId,document,phone,storeId,JSON.stringify(defaultSender)]);
    await conn.query("COMMIT");
    return rows[0];
  } catch(error){await conn.query("ROLLBACK");throw error;} finally{conn.release();}
}

async function transitionCollection({collectionId,user,status,assignedStoreId,scheduledFor,notes,pickupRate,dropoffRate}) {
  const conn=await database().connect();
  try {
    await conn.query("BEGIN");
    const result=await conn.query("SELECT * FROM collection_requests WHERE id=$1 FOR UPDATE",[collectionId]);
    const current=result.rows[0];
    pointRules.assert(current,"Coleta não encontrada.",404);
    const admin=user.role==="ADMIN";
    pointRules.assert(admin||Boolean(user.storeId&&current.assigned_store_id===user.storeId),"Esta coleta não está atribuída ao seu ponto.",403);
    const nextStatus=String(status||current.status).toUpperCase();
    pointRules.assert(pointRules.canTransition(current.service_type,current.status,nextStatus),"Transição de coleta inválida.",409);
    pointRules.assert(admin||assignedStoreId===undefined||assignedStoreId===current.assigned_store_id,"Somente a administração pode direcionar coletas.",403);
    const storeId=admin&&assignedStoreId!==undefined?assignedStoreId:current.assigned_store_id;
    const reassign=storeId!==current.assigned_store_id;
    pointRules.assert(!reassign||pointRules.canReassign(current.status),"Não é possível redirecionar uma coleta finalizada.",409);
    let rate=Number(current.point_rate),point=Number(current.point_compensation),postal=Number(current.postal_compensation);
    if(reassign){
      if(storeId){
        const store=await conn.query("SELECT id FROM stores WHERE id=$1 AND active=TRUE AND pickup_enabled=TRUE FOR SHARE",[storeId]);
        pointRules.assert(store.rows[0],"Ponto inativo ou indisponível para coleta.",400);
      }
      rate=storeId?(current.service_type==='PICKUP'?pickupRate:dropoffRate):0;
      const pricing=pointRules.collectionPricing(Number(current.package_count),Number(current.fee_per_package),rate);
      point=pricing.pointCompensation;postal=pricing.postalCompensation;
    }
    pointRules.assert(!['ASSIGNED','ACCEPTED','EN_ROUTE','COLLECTED','RECEIVED_AT_POINT','COMPLETED'].includes(nextStatus)||storeId,"Atribua um ponto antes de avançar a coleta.");
    const {rows}=await conn.query(
      `UPDATE collection_requests SET status=$2,assigned_store_id=$3,point_rate=$4,point_compensation=$5,postal_compensation=$6,
        scheduled_for=$7,notes=$8,assigned_at=CASE WHEN $3::uuid IS NOT NULL THEN COALESCE(assigned_at,NOW()) ELSE NULL END,
        completed_at=CASE WHEN $2 IN ('COLLECTED','RECEIVED_AT_POINT','COMPLETED') THEN COALESCE(completed_at,NOW()) ELSE completed_at END,updated_at=NOW()
       WHERE id=$1 RETURNING *`,
      [collectionId,nextStatus,storeId,rate,point,postal,scheduledFor===undefined?current.scheduled_for:scheduledFor,notes===undefined?current.notes:notes]);
    let order=null;
    if(current.freight_order_id){
      const r=await conn.query("SELECT * FROM freight_orders WHERE id=$1 FOR UPDATE",[current.freight_order_id]);order=r.rows[0];
      pointRules.assert(nextStatus!=="CANCELED"||order?.payment_status!=="PAID"||Number(order.first_mile_fee)<=0,"Coleta paga requer fluxo de estorno antes do cancelamento.",409);
      // O rateio da coleta permanece no registro da coleta; nunca reabre o frete postado.
      if(reassign&&order&&!order.price_locked_at)
        await conn.query("UPDATE freight_orders SET postal_revenue_total=postal_revenue_total+$2,updated_at=NOW() WHERE id=$1",[order.id,round2(postal-Number(current.postal_compensation))]);
    }
    const completed=current.service_type==='PICKUP'?['COLLECTED','COMPLETED'].includes(nextStatus):['RECEIVED_AT_POINT','COMPLETED'].includes(nextStatus);
    const paymentStatus=pointRules.earningStatus(rows[0],order);
    if(completed&&paymentStatus){
      await conn.query(`INSERT INTO point_earnings(id,store_id,client_user_id,earning_type,amount,status,reference_type,reference_id,metadata)
        VALUES($1,$2,$3,$4,$5,$6,'COLLECTION',$7,$8::jsonb)
        ON CONFLICT(store_id,earning_type,reference_type,reference_id) DO NOTHING`,
        [id(),storeId,current.client_user_id,current.service_type==='PICKUP'?'PICKUP':'DROPOFF',point,paymentStatus,collectionId,JSON.stringify({packages:current.package_count,serviceType:current.service_type})]);
    }
    await conn.query("COMMIT");
    return rows[0];
  } catch(error){await conn.query("ROLLBACK");throw error;} finally{conn.release();}
}

async function createCustomerAccount({ userId, document="", phone="", companyName="", referralStoreId=null, defaultSender={} }) {
  const db = database();
  const { rows } = await db.query(
    `INSERT INTO customer_accounts(user_id,document,phone,company_name,referral_store_id,default_sender)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb)
     ON CONFLICT(user_id) DO UPDATE SET
       document=COALESCE(NULLIF(EXCLUDED.document,''),customer_accounts.document),
       phone=COALESCE(NULLIF(EXCLUDED.phone,''),customer_accounts.phone),
       company_name=COALESCE(NULLIF(EXCLUDED.company_name,''),customer_accounts.company_name),
       referral_store_id=COALESCE(customer_accounts.referral_store_id,EXCLUDED.referral_store_id),
       default_sender=CASE WHEN EXCLUDED.default_sender='{}'::jsonb THEN customer_accounts.default_sender ELSE EXCLUDED.default_sender END,
       updated_at=NOW()
     RETURNING *`,
    [userId,document,phone,companyName,referralStoreId,JSON.stringify(defaultSender||{})]
  );
  return rows[0];
}

async function getCustomerAccount(userId) {
  const db = database();
  const { rows } = await db.query(
    `SELECT c.*,u.email,u.name,s.name AS referral_store_name,s.code AS referral_store_code
       FROM customer_accounts c
       JOIN app_users u ON u.id=c.user_id
       LEFT JOIN stores s ON s.id=c.referral_store_id
      WHERE c.user_id=$1 LIMIT 1`,
    [userId]
  );
  return rows[0] || null;
}

async function updateCustomerProfile(userId,{phone,companyName,defaultSender}) {
  const {rows}=await database().query(
    `UPDATE customer_accounts
        SET phone=$2,company_name=$3,default_sender=$4::jsonb,updated_at=NOW()
      WHERE user_id=$1 RETURNING *`,
    [userId,phone,companyName,JSON.stringify(defaultSender)]
  );
  return rows[0]||null;
}

async function listCustomerAddresses(userId) {
  const {rows}=await database().query(
    `SELECT id,kind,label,address_data,created_at
       FROM customer_saved_addresses WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50`,
    [userId]
  );
  return rows;
}

async function createCustomerAddress(userId,{kind,label,address}) {
  const conn=await database().connect();
  try {
    await conn.query("BEGIN");
    const account=await conn.query("SELECT user_id FROM customer_accounts WHERE user_id=$1 FOR UPDATE",[userId]);
    if(!account.rows[0]) throw Object.assign(new Error("Conta cliente não encontrada."),{status:404});
    const count=await conn.query("SELECT COUNT(*)::int AS count FROM customer_saved_addresses WHERE user_id=$1",[userId]);
    if(Number(count.rows[0].count)>=50) throw Object.assign(new Error("Limite de 50 endereços salvos atingido."),{status:400});
    const {rows}=await conn.query(
      `INSERT INTO customer_saved_addresses(id,user_id,kind,label,address_data)
       VALUES($1,$2,$3,$4,$5::jsonb)
       RETURNING id,kind,label,address_data,created_at`,
      [id(),userId,kind,label,JSON.stringify(address)]
    );
    await conn.query("COMMIT");
    return rows[0];
  }catch(error){await conn.query("ROLLBACK");throw error;}finally{conn.release();}
}

async function deleteCustomerAddress(userId,addressId) {
  const {rowCount}=await database().query(
    "DELETE FROM customer_saved_addresses WHERE id=$1 AND user_id=$2",
    [addressId,userId]
  );
  return rowCount>0;
}

async function createQuoteShare(userId,quoteData){
  const token=crypto.randomBytes(24).toString("base64url");
  const tokenHash=crypto.createHash("sha256").update(token).digest("hex");
  const conn=await database().connect();
  try{
    await conn.query("BEGIN");
    const owner=await conn.query("SELECT id FROM app_users WHERE id=$1 AND active=TRUE FOR UPDATE",[userId]);
    if(!owner.rows.length)throw Object.assign(new Error("Sua sessão não está ativa."),{status:403});
    const amount=await conn.query(
      "SELECT COUNT(*)::int AS total FROM quote_shares WHERE created_by=$1 AND created_at>NOW()-INTERVAL '24 hours'",
      [userId]
    );
    if(Number(amount.rows[0].total)>=100)throw Object.assign(new Error("Limite de 100 links de cotação por dia atingido."),{status:429});
    await conn.query("DELETE FROM quote_shares WHERE expires_at<NOW()");
    await conn.query(
      "INSERT INTO quote_shares(token_hash,created_by,quote_data,expires_at) VALUES($1,$2,$3::jsonb,NOW()+INTERVAL '24 hours')",
      [tokenHash,userId,JSON.stringify(quoteData)]
    );
    await conn.query("COMMIT");
    return token;
  }catch(error){await conn.query("ROLLBACK");throw error;}finally{conn.release();}
}

async function getQuoteShare(token){
  if(typeof token!=="string"||!/^[A-Za-z0-9_-]{32}$/.test(token))return null;
  const tokenHash=crypto.createHash("sha256").update(token).digest("hex");
  const {rows}=await database().query(
    "SELECT quote_data,expires_at,created_at FROM quote_shares WHERE token_hash=$1 AND expires_at>NOW() LIMIT 1",
    [tokenHash]
  );
  return rows[0]||null;
}

async function findStoreByReferralCode(code) {
  const db = database();
  const { rows } = await db.query(
    "SELECT * FROM stores WHERE active=TRUE AND (UPPER(referral_code)=UPPER($1) OR UPPER(code)=UPPER($1)) LIMIT 1",
    [String(code||"").trim()]
  );
  return rows[0] || null;
}

async function listPublicStores() {
  const db = database();
  const { rows } = await db.query(
    `SELECT id,code,name,address,pickup_enabled,pickup_radius_km,latitude,longitude,
            referral_code
       FROM stores
      WHERE active=TRUE AND unit_type IN ('POINT','MIXED')
      ORDER BY name`
  );
  return rows;
}

async function listPickupStores() {
  const db = database();
  const { rows } = await db.query(
    `SELECT id,code,name,address,pickup_enabled,pickup_radius_km,latitude,longitude,
            pickup_rate,dropoff_rate,referral_code
       FROM stores
      WHERE active=TRUE AND pickup_enabled=TRUE AND unit_type IN ('POINT','MIXED')
      ORDER BY name`
  );
  return rows;
}

async function updateStorePickupSettings(storeId,{enabled,radiusKm,latitude,longitude}){
  const db=database();
  const {rows}=await db.query(
    `UPDATE stores SET
       pickup_enabled=$2,
       pickup_radius_km=$3,
       latitude=$4,
       longitude=$5,
       updated_at=NOW()
     WHERE id=$1 RETURNING *`,
    [storeId,Boolean(enabled),Math.max(1,Number(radiusKm||10)),
     latitude==null||latitude===""?null:Number(latitude),
     longitude==null||longitude===""?null:Number(longitude)]
  );
  return rows[0]||null;
}

async function getWallet(userId) {
  const account = await getCustomerAccount(userId);
  if (!account) return null;
  return { balance: Number(account.wallet_balance||0), account };
}

async function listWalletTransactions(userId, limit=100) {
  const db = database();
  const { rows } = await db.query(
    `SELECT * FROM wallet_transactions
      WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2`,
    [userId,Math.max(1,Math.min(250,Number(limit)||100))]
  );
  return rows;
}

async function creditWallet(userId, amount, { type="TOPUP", description="", externalRef=null, orderId=null, idempotencyKey=null, metadata={} }={}) {
  amount=round2(amount);
  if (!Number.isFinite(amount)||!(amount>0)) throw new Error("Valor de crédito inválido.");
  return withTransaction(database(),async db=>{
    const locked=await db.query("SELECT wallet_balance FROM customer_accounts WHERE user_id=$1 FOR UPDATE",[userId]);
    if(!locked.rows[0])throw new Error("Conta cliente não encontrada.");
    if (idempotencyKey) {
      const existing=await db.query("SELECT user_id,amount,transaction_type,order_id FROM wallet_transactions WHERE idempotency_key=$1 LIMIT 1",[idempotencyKey]);
      if (existing.rows[0]) {
        const previous=existing.rows[0];
        if(previous.user_id!==userId||Number(previous.amount)!==amount||previous.transaction_type!==type||(previous.order_id||null)!==(orderId||null)){
          throw Object.assign(new Error("Identificador já utilizado em outra movimentação."),{status:409});
        }

        return { duplicate:true, balance:Number(locked.rows[0].wallet_balance) };
      }
    }
    const updated=await db.query(
      `UPDATE customer_accounts SET wallet_balance=wallet_balance+$2,updated_at=NOW()
        WHERE user_id=$1 RETURNING wallet_balance`,
      [userId,amount]
    );
    if(!updated.rows[0]) throw new Error("Conta cliente não encontrada.");
    await db.query(
      `INSERT INTO wallet_transactions(
        id,user_id,transaction_type,amount,status,description,external_ref,order_id,idempotency_key,metadata
      ) VALUES($1,$2,$3,$4,'POSTED',$5,$6,$7,$8,$9::jsonb)`,
      [id(),userId,type,amount,description,externalRef,orderId,idempotencyKey,JSON.stringify(metadata||{})]
    );

    return { duplicate:false,balance:Number(updated.rows[0].wallet_balance) };
  });
}

async function debitWallet(userId, amount, { description="", orderId=null, idempotencyKey=null, metadata={} }={}) {
  amount=round2(amount);
  if (!Number.isFinite(amount)||!(amount>0)) throw new Error("Valor de débito inválido.");
  return withTransaction(database(),async db=>{
    const locked=await db.query("SELECT wallet_balance FROM customer_accounts WHERE user_id=$1 FOR UPDATE",[userId]);
    if(!locked.rows[0])throw new Error("Conta cliente não encontrada.");
    if(idempotencyKey){
      const existing=await db.query("SELECT user_id,amount,transaction_type,order_id FROM wallet_transactions WHERE idempotency_key=$1 LIMIT 1",[idempotencyKey]);
      if(existing.rows[0]){
        const previous=existing.rows[0];
        if(previous.user_id!==userId||Number(previous.amount)!==-amount||previous.transaction_type!=="SHIPMENT_DEBIT"||(previous.order_id||null)!==(orderId||null)){
          throw Object.assign(new Error("Identificador já utilizado em outra movimentação."),{status:409});
        }

        return {duplicate:true,balance:Number(locked.rows[0].wallet_balance)};
      }
    }
    const updated=await db.query(
      `UPDATE customer_accounts SET wallet_balance=wallet_balance-$2,updated_at=NOW()
        WHERE user_id=$1 AND wallet_balance >= $2 RETURNING wallet_balance`,
      [userId,amount]
    );
    if(!updated.rows[0]) throw new Error("Saldo insuficiente.");
    await db.query(
      `INSERT INTO wallet_transactions(
        id,user_id,transaction_type,amount,status,description,order_id,idempotency_key,metadata
      ) VALUES($1,$2,'SHIPMENT_DEBIT',$3,'POSTED',$4,$5,$6,$7::jsonb)`,
      [id(),userId,-amount,description,orderId,idempotencyKey,JSON.stringify(metadata||{})]
    );

    return {duplicate:false,balance:Number(updated.rows[0].wallet_balance)};
  });
}

async function createTopup({ userId, amount, fee=0, totalAmount, paymentMethod, provider="ASAAS", isSimulation=false }) {
  const db=database();
  const {rows}=await db.query(
    `INSERT INTO wallet_topups(id,user_id,amount,fee,total_amount,payment_method,status,provider,is_simulation)
     VALUES($1,$2,$3,$4,$5,$6,'PENDING',$7,$8) RETURNING *`,
    [id(),userId,round2(amount),round2(fee),round2(totalAmount),paymentMethod,provider,isSimulation]
  );
  return rows[0];
}

async function setTopupCheckout(topupId,{checkoutId,checkoutUrl,fee,totalAmount}) {
  const db=database();
  const {rows}=await db.query(
    `UPDATE wallet_topups SET checkout_id=$2,checkout_url=$3,fee=$4,total_amount=$5
      WHERE id=$1 RETURNING *`,
    [topupId,checkoutId,checkoutUrl,round2(fee),round2(totalAmount)]
  );
  return rows[0]||null;
}

async function getTopupByCheckoutId(checkoutId){
  const db=database();
  const {rows}=await db.query("SELECT * FROM wallet_topups WHERE checkout_id=$1 LIMIT 1",[checkoutId]);
  return rows[0]||null;
}

async function getTopup(idValue,userId=null){
  const db=database(); const p=[idValue]; let sql="SELECT * FROM wallet_topups WHERE id=$1";
  if(userId){p.push(userId);sql+=" AND user_id=$2";}
  const {rows}=await db.query(sql+" LIMIT 1",p); return rows[0]||null;
}

async function listTopups(userId,limit=50){
  const db=database();
  const {rows}=await db.query(
    "SELECT * FROM wallet_topups WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2",
    [userId,Math.max(1,Math.min(100,Number(limit)||50))]
  ); return rows;
}

async function markTopupPaid(topupId){
  return withTransaction(database(),async db=>{
    const locked=await db.query("SELECT * FROM wallet_topups WHERE id=$1 FOR UPDATE",[topupId]);
    const topup=locked.rows[0];
    if(!topup) throw new Error("Recarga não encontrada.");
    if(topup.status==="PAID"){

      return topup;
    }
    if(!Number.isFinite(Number(topup.amount))||Number(topup.amount)<=0)throw new Error("Valor de recarga inválido.");
    await db.query("UPDATE wallet_topups SET status='PAID',paid_at=NOW() WHERE id=$1",[topupId]);
    const updated=await db.query(
      "UPDATE customer_accounts SET wallet_balance=wallet_balance+$2,updated_at=NOW() WHERE user_id=$1 RETURNING wallet_balance",
      [topup.user_id,topup.amount]
    );
    if(!updated.rows[0])throw new Error("Conta cliente não encontrada.");
    const posted=await db.query(
      `INSERT INTO wallet_transactions(
       id,user_id,transaction_type,amount,status,description,external_ref,idempotency_key,metadata
      ) VALUES($1,$2,'TOPUP',$3,'POSTED','Recarga de saldo Postal',$4,$5,$6::jsonb)
      ON CONFLICT(idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING id`,
      [id(),topup.user_id,topup.amount,topup.checkout_id,"topup:"+topup.id,JSON.stringify({topupId:topup.id,simulation:topup.is_simulation})]
    );

    if(!posted.rows[0])throw new Error("Recarga com lançamento existente exige conciliação.");
    return {...topup,status:"PAID",balance:Number(updated.rows[0]?.wallet_balance||0)};
  });
}

async function updateTopupStatus(topupId,status){
  const db=database();
  const {rows}=await db.query(
    "UPDATE wallet_topups SET status=$2 WHERE id=$1 RETURNING *",
    [topupId,status]
  );
  return rows[0]||null;
}

async function insertClientOrder(order){
  const db=database();
  const {rows}=await db.query(
    `INSERT INTO freight_orders(
      id,store_id,client_user_id,referral_store_id,referral_commission,
      partner_email,status,payment_method,payment_status,payment_provider,
      payment_amount,payment_surcharge,cash_remittance_amount,
      sale_price,addons_total,customer_subtotal,
      point_revenue_total,postal_revenue_total,provider_revenue_total,
      partner_commission,postal_margin,provider_cost,
      first_mile_type,first_mile_fee,package_count,
      postal_company_id,carrier,service_name,deadline,quote_token,
      sender,recipient,items,invoice_number,package_data
    ) VALUES(
      $1,NULL,$2,$3,$4,
      $5,$6,'SALDO','PAID','POSTAL_WALLET',
      $7,0,0,
      $8,0,$9,
      0,$10,$11,
      0,$12,$13,
      $14,$15,$16,
      $17,$18,$19,$20,$21,
      $22::jsonb,$23::jsonb,$24::jsonb,$25,$26::jsonb
    ) RETURNING *`,
    [
      order.id,order.clientUserId,order.referralStoreId||null,order.referralCommission||0,
      order.partnerEmail,order.status,order.totalAmount,order.freightPrice,order.customerSubtotal,
      order.postalRevenueTotal,order.providerCost,order.postalMargin,order.firstMileType,order.firstMileFee,order.packageCount,
      order.postalCompanyId||null,order.carrier||"",order.serviceName||"",order.deadline||0,order.quoteToken,
      JSON.stringify(order.sender||{}),JSON.stringify(order.recipient||{}),JSON.stringify(order.items||[]),
      order.invoiceNumber||"",JSON.stringify(order.packageData||{})
    ]
  ); return rows[0];
}

async function createClientOrderAndDebit(order){
  const total=round2(order.totalAmount);
  if(!Number.isFinite(total)||total<=0)throw new Error("Valor de envio inválido.");
  return withTransaction(database(),async db=>{
    if(order.bulkRowKey){
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))",[order.clientUserId+"|"+order.bulkRowKey]);
      const previous=await db.query(
        "SELECT * FROM freight_orders WHERE client_user_id=$1 AND client_bulk_row_key=$2 LIMIT 1",
        [order.clientUserId,order.bulkRowKey]
      );
      if(previous.rows[0]){
        const balance=await db.query("SELECT wallet_balance FROM customer_accounts WHERE user_id=$1",[order.clientUserId]);

        return {order:previous.rows[0],balance:Number(balance.rows[0]?.wallet_balance||0),alreadyCreated:true};
      }
    }
    const wallet=await db.query(
      `UPDATE customer_accounts SET wallet_balance=wallet_balance-$2,updated_at=NOW()
        WHERE user_id=$1 AND wallet_balance >= $2 RETURNING wallet_balance`,
      [order.clientUserId,total]
    );
    if(!wallet.rows[0]) throw new Error("Saldo insuficiente.");

    const {rows}=await db.query(
      `INSERT INTO freight_orders(
        id,store_id,client_user_id,referral_store_id,referral_commission,
        partner_email,status,payment_method,payment_status,payment_provider,
        payment_amount,payment_surcharge,cash_remittance_amount,
        sale_price,addons_total,customer_subtotal,
        point_revenue_total,postal_revenue_total,provider_revenue_total,
        partner_commission,postal_margin,provider_cost,
        first_mile_type,first_mile_fee,package_count,
        postal_company_id,carrier,service_name,deadline,quote_token,
        sender,recipient,items,invoice_number,package_data,client_bulk_row_key,hub_transfer_fee_per_package,hub_transfer_total,paid_at
      ) VALUES(
        $1,NULL,$2,$3,$4,
        $5,$6,'SALDO','PAID','POSTAL_WALLET',
        $7,0,0,
        $8,0,$9,
        0,$10,$11,
        0,$12,$13,
        $14,$15,$16,
        $17,$18,$19,$20,$21,
        $22::jsonb,$23::jsonb,$24::jsonb,$25,$26::jsonb,$27,$28,$29,NOW()
      ) RETURNING *`,
      [
        order.id,order.clientUserId,order.referralStoreId||null,order.referralCommission||0,
        order.partnerEmail,order.status,total,order.freightPrice,order.customerSubtotal,
        order.postalRevenueTotal,order.providerCost,order.postalMargin,
        order.firstMileType,order.firstMileFee,order.packageCount,
        order.postalCompanyId||null,order.carrier||"",order.serviceName||"",order.deadline||0,order.quoteToken,
        JSON.stringify(order.sender||{}),JSON.stringify(order.recipient||{}),JSON.stringify(order.items||[]),
        order.invoiceNumber||"",JSON.stringify(order.packageData||{}),order.bulkRowKey||null,
        Number(order.hubTransferFeePerPackage||0),Number(order.hubTransferTotal||0)
      ]
    );

    await db.query(
      `INSERT INTO wallet_transactions(
        id,user_id,transaction_type,amount,status,description,order_id,idempotency_key,metadata
      ) VALUES($1,$2,'SHIPMENT_DEBIT',$3,'POSTED',$4,$5,$6,$7::jsonb)`,
      [
        id(),order.clientUserId,-total,
        "Pagamento de envio Postal",order.id,"client-order:"+order.id,
        JSON.stringify({freight:round2(order.freightPrice),firstMile:round2(order.firstMileFee)})
      ]
    );

    return {order:rows[0],balance:Number(wallet.rows[0].wallet_balance)};
  });
}

async function getClientOrderByBulkKey(userId,key){
  const db=database();
  const {rows}=await db.query(
    "SELECT * FROM freight_orders WHERE client_user_id=$1 AND client_bulk_row_key=$2 LIMIT 1",
    [userId,String(key||"")]
  );
  return rows[0]||null;
}

async function listClientOrders(userId,limit=100){
  const db=database();
  const {rows}=await db.query(
    `SELECT f.*,
       COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.created_at) FROM order_events e WHERE e.order_id=f.id),'[]'::jsonb) AS events
       FROM freight_orders f
      WHERE f.client_user_id=$1
      ORDER BY f.created_at DESC LIMIT $2`,
    [userId,Math.max(1,Math.min(250,Number(limit)||100))]
  ); return rows;
}

async function getClientOrder(orderId,userId){
  const db=database();
  const {rows}=await db.query(
    `SELECT f.*,
       COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.created_at) FROM order_events e WHERE e.order_id=f.id),'[]'::jsonb) AS events
       FROM freight_orders f WHERE f.id=$1 AND f.client_user_id=$2 LIMIT 1`,
    [orderId,userId]
  ); return rows[0]||null;
}

function geoDistanceKm(aLat,aLng,bLat,bLng){
  const vals=[aLat,aLng,bLat,bLng].map(Number);
  if(vals.some(v=>!Number.isFinite(v))) return null;
  const [lat1,lon1,lat2,lon2]=vals; const r=6371;
  const dLat=(lat2-lat1)*Math.PI/180,dLon=(lon2-lon1)*Math.PI/180;
  const x=Math.sin(dLat/2)**2+Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLon/2)**2;
  return 2*r*Math.asin(Math.sqrt(x));
}

async function choosePickupStore({address={},latitude=null,longitude=null}){
  const stores=await listPickupStores();
  if(!stores.length) return null;
  const cep=String(address.cep||"").replace(/\D/g,"");
  const city=String(address.city||"").toLowerCase();
  const state=String(address.state||address.uf||"").toLowerCase();

  const scored=stores.map(store=>{
    const dist=geoDistanceKm(latitude,longitude,store.latitude,store.longitude);
    const a=store.address||{};
    const storeCep=String(a.cep||"").replace(/\D/g,"");
    const storeCity=String(a.city||"").toLowerCase();
    const storeState=String(a.state||a.uf||"").toLowerCase();
    let score=100000;
    if(dist!=null) score=dist;
    else if(cep&&storeCep&&cep.slice(0,5)===storeCep.slice(0,5)) score=1;
    else if(city&&storeCity&&city===storeCity&&(!state||!storeState||state===storeState)) score=10;
    return {store,score,dist};
  }).sort((a,b)=>a.score-b.score);
  const best=scored[0]||null;
  if(!best||best.score>=100000) return null;
  if(best.dist!=null&&best.dist>Number(best.store.pickup_radius_km||10)) return null;
  return best;
}

async function createCollectionRequest(request){
  const db=database();
  const {rows}=await db.query(
    `INSERT INTO collection_requests(
      id,client_user_id,freight_order_id,service_type,status,package_count,
      fee_per_package,total_fee,assigned_store_id,point_rate,point_compensation,postal_compensation,
      address,latitude,longitude,scheduled_for,notes,assigned_at,
      requester_name,requester_phone,requester_document,created_by_user_id,request_key
    ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17,
      CASE WHEN $9::uuid IS NULL THEN NULL ELSE NOW() END,$18,$19,$20,$21,$22)
    ON CONFLICT(created_by_user_id,request_key) WHERE request_key IS NOT NULL
    DO UPDATE SET request_key=collection_requests.request_key
    RETURNING *`,
    [
      id(),request.clientUserId||null,request.freightOrderId||null,request.serviceType,request.status,request.packageCount,
      request.feePerPackage,request.totalFee,request.assignedStoreId||null,request.pointRate||0,
      request.pointCompensation||0,request.postalCompensation||0,JSON.stringify(request.address||{}),
      request.latitude||null,request.longitude||null,request.scheduledFor||null,request.notes||"",
      request.requesterName||"",request.requesterPhone||"",request.requesterDocument||"",request.createdByUserId||null,request.requestKey||null
    ]
  ); return rows[0];
}

async function listCollections({clientUserId=null,storeId=null,all=false}={},limit=100){
  const db=database(); const where=[],params=[];
  if(!all&&clientUserId){params.push(clientUserId);where.push("c.client_user_id=$"+params.length);}
  if(!all&&storeId){params.push(storeId);where.push("c.assigned_store_id=$"+params.length);}
  params.push(Math.max(1,Math.min(250,Number(limit)||100)));
  const {rows}=await db.query(
    `SELECT c.*,COALESCE(NULLIF(c.requester_name,''),u.name,'Cliente') AS client_name,
            u.email AS client_email,COALESCE(NULLIF(c.requester_phone,''),'') AS client_phone,
            COALESCE(NULLIF(c.requester_document,''),'') AS client_document,
            s.name AS store_name,s.code AS store_code
       FROM collection_requests c
       LEFT JOIN app_users u ON u.id=c.client_user_id
       LEFT JOIN stores s ON s.id=c.assigned_store_id
       ${where.length?"WHERE "+where.join(" AND "):""}
      ORDER BY c.requested_at DESC LIMIT $${params.length}`,params
  ); return rows;
}

async function getCollection(collectionId){
  const db=database();
  const {rows}=await db.query(
    `SELECT c.*,COALESCE(NULLIF(c.requester_name,''),u.name,'Cliente') AS client_name,
            u.email AS client_email,COALESCE(NULLIF(c.requester_phone,''),'') AS client_phone,
            COALESCE(NULLIF(c.requester_document,''),'') AS client_document,
            s.name AS store_name,s.code AS store_code
       FROM collection_requests c LEFT JOIN app_users u ON u.id=c.client_user_id
       LEFT JOIN stores s ON s.id=c.assigned_store_id WHERE c.id=$1 LIMIT 1`,
    [collectionId]
  ); return rows[0]||null;
}

async function updateCollection(collectionId,patch){
  const db=database(); const current=await getCollection(collectionId); if(!current)return null;
  const nextPostal=Number((patch.postalCompensation ?? current.postal_compensation) || 0);
  const previousPostal=Number(current.postal_compensation||0);
  const {rows}=await db.query(
    `UPDATE collection_requests SET
      status=$2,assigned_store_id=$3,point_rate=$4,point_compensation=$5,postal_compensation=$6,
      scheduled_for=$7,notes=$8,assigned_at=CASE WHEN $3::uuid IS NOT NULL AND assigned_at IS NULL THEN NOW() ELSE assigned_at END,
      completed_at=CASE WHEN $2 IN ('COLLECTED','RECEIVED_AT_POINT','COMPLETED') THEN COALESCE(completed_at,NOW()) ELSE completed_at END,
      updated_at=NOW()
     WHERE id=$1 RETURNING *`,
    [
      collectionId,patch.status??current.status,patch.assignedStoreId??current.assigned_store_id,
      patch.pointRate??Number(current.point_rate),patch.pointCompensation??Number(current.point_compensation),
      nextPostal,patch.scheduledFor??current.scheduled_for,
      patch.notes??current.notes
    ]
  );
  if(rows[0]?.freight_order_id && Math.abs(nextPostal-previousPostal)>0.0001){
    await db.query(
      `UPDATE freight_orders
          SET postal_revenue_total=postal_revenue_total+$2,updated_at=NOW()
        WHERE id=$1 AND price_locked_at IS NULL`,
      [rows[0].freight_order_id,round2(nextPostal-previousPostal)]
    );
  }
  return rows[0]||null;
}

async function createPointEarning({storeId,clientUserId=null,earningType,amount,referenceType,referenceId,status="EARNED",metadata={}}){
  const db=database();
  const {rows}=await db.query(
    `INSERT INTO point_earnings(
      id,store_id,client_user_id,earning_type,amount,status,reference_type,reference_id,metadata
    ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
    ON CONFLICT(store_id,earning_type,reference_type,reference_id) DO UPDATE SET
      amount=EXCLUDED.amount,metadata=EXCLUDED.metadata
    RETURNING *`,
    [id(),storeId,clientUserId,earningType,round2(amount),status,referenceType,String(referenceId),JSON.stringify(metadata||{})]
  ); return rows[0];
}

async function listPointEarnings(storeId,limit=100){
  const db=database();
  const {rows}=await db.query(
    "SELECT * FROM point_earnings WHERE store_id=$1 ORDER BY created_at DESC LIMIT $2",
    [storeId,Math.max(1,Math.min(250,Number(limit)||100))]
  );return rows;
}

async function referralStats(storeId){
  const db=database();
  const {rows}=await db.query(
    `SELECT
      (SELECT COUNT(*) FROM customer_accounts WHERE referral_store_id=$1)::int AS referred_clients,
      (SELECT COUNT(*) FROM freight_orders WHERE referral_store_id=$1 AND client_user_id IS NOT NULL)::int AS referred_shipments,
      COALESCE((SELECT SUM(amount) FROM point_earnings WHERE store_id=$1 AND earning_type='REFERRAL' AND status='EARNED'),0) AS referral_earnings,
      COALESCE((SELECT SUM(amount) FROM point_earnings WHERE store_id=$1 AND earning_type='PICKUP' AND status='EARNED'),0) AS pickup_earnings,
      COALESCE((SELECT SUM(amount) FROM point_earnings WHERE store_id=$1 AND earning_type='DROPOFF' AND status='EARNED'),0) AS dropoff_earnings,
      COALESCE((SELECT SUM(amount) FROM point_earnings WHERE store_id=$1 AND earning_type='DELIVERY' AND status IN ('EARNED','PAID')),0) AS delivery_earnings`,
    [storeId]
  ); return rows[0];
}

async function createConnection({userId,platform,displayName=""}){
  const db=database();
  const {rows}=await db.query(
    `INSERT INTO ecommerce_connections(id,user_id,platform,provider,display_name,status,config)
     VALUES($1,$2,$3,'CONECTENVIOS',$4,'AWAITING_PROVIDER_AUTH',$5::jsonb) RETURNING *`,
    [id(),userId,platform,displayName,JSON.stringify({whiteLabel:"POSTAL_SERVICOS",bridge:"CONECTENVIOS"})]
  ); return rows[0];
}

async function listConnections(userId){
  const db=database();
  const {rows}=await db.query(
    `SELECT c.*,
      (SELECT COUNT(*) FROM ecommerce_orders o WHERE o.connection_id=c.id)::int AS imported_orders
      FROM ecommerce_connections c WHERE c.user_id=$1 ORDER BY c.created_at DESC`,
    [userId]
  );return rows;
}

async function listBridgeConnections(status=null,limit=100){
  const db=database();
  const safe=Math.max(1,Math.min(250,Number(limit)||100));
  const params=[];
  let where="";
  if(status){ params.push(status); where="WHERE c.status=$1"; }
  params.push(safe);
  const limitPlaceholder="$"+params.length;
  const {rows}=await db.query(
    `SELECT c.id,c.user_id,c.platform,c.display_name,c.external_store_id,c.status,
            c.authorization_url,c.config,c.last_sync_at,c.created_at,c.updated_at,
            u.email AS client_email,u.name AS client_name
       FROM ecommerce_connections c
       JOIN app_users u ON u.id=c.user_id
       ${where}
       ORDER BY c.updated_at ASC
       LIMIT ${limitPlaceholder}`,
    params
  );
  return rows;
}

async function getConnectionById(connectionId){
  const db=database();
  const {rows}=await db.query(
    `SELECT c.*,u.email AS client_email,u.name AS client_name
       FROM ecommerce_connections c JOIN app_users u ON u.id=c.user_id
      WHERE c.id=$1 LIMIT 1`,
    [connectionId]
  );
  return rows[0]||null;
}

async function claimConnectionAuthorization(connectionId,userId){
  const db=database();
  const {rows}=await db.query(
    `UPDATE ecommerce_connections SET status='AUTHORIZING',updated_at=NOW()
      WHERE id=$1 AND user_id=$2 AND status='AWAITING_PROVIDER_AUTH' RETURNING *`,
    [connectionId,userId]
  );
  return rows[0]||null;
}

async function updateConnection(connectionId,userId,patch){
  const db=database();
  const {rows}=await db.query(
    `UPDATE ecommerce_connections SET
      display_name=COALESCE($3,display_name),external_store_id=COALESCE($4,external_store_id),
      status=COALESCE($5,status),authorization_url=COALESCE($6,authorization_url),
      config=COALESCE($7::jsonb,config),last_sync_at=CASE WHEN $8 THEN NOW() ELSE last_sync_at END,updated_at=NOW()
      WHERE id=$1 AND user_id=$2 RETURNING *`,
    [connectionId,userId,patch.displayName??null,patch.externalStoreId??null,patch.status??null,
     patch.authorizationUrl??null,patch.config?JSON.stringify(patch.config):null,Boolean(patch.markSynced)]
  );return rows[0]||null;
}

async function deleteConnection(connectionId,userId){
  const db=database();
  const {rows}=await db.query(
    "DELETE FROM ecommerce_connections WHERE id=$1 AND user_id=$2 RETURNING *",
    [connectionId,userId]
  );
  return rows[0]||null;
}

async function importEcommerceOrder({connectionId,externalOrderId,customerName="",externalStatus="",payload={}}){
  const db=database();
  const {rows}=await db.query(
    `INSERT INTO ecommerce_orders(id,connection_id,external_order_id,customer_name,external_status,payload)
     VALUES($1,$2,$3,$4,$5,$6::jsonb)
     ON CONFLICT(connection_id,external_order_id) DO UPDATE SET
       customer_name=EXCLUDED.customer_name,external_status=EXCLUDED.external_status,payload=EXCLUDED.payload,updated_at=NOW()
     RETURNING *`,
    [id(),connectionId,String(externalOrderId),customerName,externalStatus,JSON.stringify(payload||{})]
  );return rows[0];
}

async function listEcommerceOrders(userId,limit=100){
  const db=database();
  const {rows}=await db.query(
    `SELECT o.*,c.platform,c.display_name AS connection_name
       FROM ecommerce_orders o JOIN ecommerce_connections c ON c.id=o.connection_id
      WHERE c.user_id=$1 ORDER BY o.created_at DESC LIMIT $2`,
    [userId,Math.max(1,Math.min(250,Number(limit)||100))]
  );return rows;
}

async function listClientsByStore(storeId,limit=100){
  const db=database();
  const {rows}=await db.query(
    `SELECT u.id,u.email,u.name,c.document,c.phone,c.company_name,c.default_sender,c.created_at,
       (SELECT COUNT(*) FROM freight_orders f WHERE f.client_user_id=u.id)::int AS shipments
       FROM customer_accounts c JOIN app_users u ON u.id=c.user_id
      WHERE c.referral_store_id=$1
      ORDER BY c.created_at DESC LIMIT $2`,
    [storeId,Math.max(1,Math.min(250,Number(limit)||100))]
  );return rows;
}

async function getImportedOrder(orderId,userId){
  const db=database();
  const {rows}=await db.query(
    `SELECT o.*,c.platform,c.display_name AS connection_name
       FROM ecommerce_orders o
       JOIN ecommerce_connections c ON c.id=o.connection_id
      WHERE o.id=$1 AND c.user_id=$2 LIMIT 1`,
    [orderId,userId]
  );
  return rows[0]||null;
}

async function linkImportedOrder(orderId,userId,freightOrderId){
  const db=database();
  const {rows}=await db.query(
    `UPDATE ecommerce_orders o SET
       freight_order_id=$3,import_status='PROCESSED',updated_at=NOW()
      FROM ecommerce_connections c
      WHERE o.id=$1 AND o.connection_id=c.id AND c.user_id=$2
      RETURNING o.*`,
    [orderId,userId,freightOrderId]
  );
  return rows[0]||null;
}

async function listClientOperations(userId,limit=250){
  const db=database();
  const safeLimit=Math.max(1,Math.min(500,Number(limit)||250));
  const [imports,shipments]=await Promise.all([
    db.query(
      `SELECT o.*,c.platform,c.display_name AS connection_name
         FROM ecommerce_orders o
         JOIN ecommerce_connections c ON c.id=o.connection_id
        WHERE c.user_id=$1 AND o.freight_order_id IS NULL
        ORDER BY o.created_at DESC LIMIT $2`,
      [userId,safeLimit]
    ),
    db.query(
      `SELECT f.*,
          eo.external_order_id AS source_order_id,
          ec.platform AS source_platform,
          ec.display_name AS source_connection_name,
          col.id AS collection_id,
          col.status AS collection_status,
          col.service_type AS collection_service_type,
          col.assigned_store_id AS collection_store_id,
          col.store_name AS collection_store_name
         FROM freight_orders f
         LEFT JOIN ecommerce_orders eo ON eo.freight_order_id=f.id
         LEFT JOIN ecommerce_connections ec ON ec.id=eo.connection_id
         LEFT JOIN LATERAL (
           SELECT cr.*,s.name AS store_name
             FROM collection_requests cr
             LEFT JOIN stores s ON s.id=cr.assigned_store_id
            WHERE cr.freight_order_id=f.id
            ORDER BY cr.requested_at DESC LIMIT 1
         ) col ON TRUE
        WHERE f.client_user_id=$1
        ORDER BY f.created_at DESC LIMIT $2`,
      [userId,safeLimit]
    )
  ]);
  return {imports:imports.rows,shipments:shipments.rows};
}

async function createBulkCollectionsAndDebit({
  userId,orderIds,address={},latitude=null,longitude=null,scheduledFor=null,notes="",
  feePerPackage=5,pointRate=3,assignedStoreId=null
}){
  const ids=[...new Set((orderIds||[]).map(String).filter(Boolean))];
  if(!ids.length) throw new Error("Selecione ao menos um envio.");
  const totalFeePerPackage=round2(feePerPackage);
  const pointPerPackage=round2(pointRate);
  if(!Number.isFinite(totalFeePerPackage)||!Number.isFinite(pointPerPackage)||totalFeePerPackage<0||pointPerPackage<0||pointPerPackage>totalFeePerPackage){
    throw new Error("Configuração financeira de coleta inválida.");
  }

  return withTransaction(database(),async db=>{
    const ordersRes=await db.query(
      `SELECT f.*
         FROM freight_orders f
        WHERE f.client_user_id=$1 AND f.id=ANY($2::uuid[])
          AND f.payment_status='PAID'
        FOR UPDATE`,
      [userId,ids]
    );
    const orders=ordersRes.rows;
    if(!orders.length) throw new Error("Nenhum envio elegível para coleta.");

    const existingRes=await db.query(
      `SELECT freight_order_id FROM collection_requests
        WHERE client_user_id=$1 AND freight_order_id=ANY($2::uuid[])
          AND status NOT IN ('CANCELED','DECLINED')`,
      [userId,ids]
    );
    const existing=new Set(existingRes.rows.map(x=>String(x.freight_order_id)));
    const eligible=orders.filter(o=>!existing.has(String(o.id)));
    if(!eligible.length) throw new Error("Os envios selecionados já possuem coleta ou postagem vinculada.");

    const totalPackages=eligible.reduce((sum,o)=>sum+Math.max(1,Number(o.package_count||1)),0);
    const totalFee=round2(totalFeePerPackage*totalPackages);

    const walletRes=await db.query(
      `UPDATE customer_accounts
          SET wallet_balance=wallet_balance-$2,updated_at=NOW()
        WHERE user_id=$1 AND wallet_balance >= $2
        RETURNING wallet_balance`,
      [userId,totalFee]
    );
    if(!walletRes.rows[0]) throw new Error("Saldo insuficiente para solicitar as coletas.");

    const created=[];
    for(const order of eligible){
      const count=Math.max(1,Number(order.package_count||1));
      const orderFee=round2(totalFeePerPackage*count);
      const pointComp=assignedStoreId?round2(pointPerPackage*count):0;
      const postalComp=round2(orderFee-pointComp);
      const collectionId=id();

      const {rows}=await db.query(
        `INSERT INTO collection_requests(
          id,client_user_id,freight_order_id,service_type,status,package_count,
          fee_per_package,total_fee,assigned_store_id,point_rate,point_compensation,postal_compensation,
          address,latitude,longitude,scheduled_for,notes,assigned_at
        ) VALUES(
          $1,$2,$3,'PICKUP',$4,$5,$6,$7,$8,$9,$10,$11,
          $12::jsonb,$13,$14,$15,$16,
          CASE WHEN $8::uuid IS NULL THEN NULL ELSE NOW() END
        ) RETURNING *`,
        [
          collectionId,userId,order.id,assignedStoreId?"ASSIGNED":"REQUESTED",count,
          totalFeePerPackage,orderFee,assignedStoreId,assignedStoreId?pointPerPackage:0,
          pointComp,postalComp,JSON.stringify(address||{}),latitude,longitude,
          scheduledFor||null,notes||""
        ]
      );
      created.push(rows[0]);

      await db.query(
        `UPDATE freight_orders SET
           first_mile_type='PICKUP',
           first_mile_fee=CASE WHEN price_locked_at IS NULL THEN $2 ELSE first_mile_fee END,
           postal_revenue_total=CASE WHEN price_locked_at IS NULL THEN postal_revenue_total+$3 ELSE postal_revenue_total END,
           updated_at=NOW()
         WHERE id=$1`,
        [order.id,orderFee,postalComp]
      );
    }

    await db.query(
      `INSERT INTO wallet_transactions(
        id,user_id,transaction_type,amount,status,description,idempotency_key,metadata
      ) VALUES($1,$2,'COLLECTION_DEBIT',$3,'POSTED',$4,$5,$6::jsonb)`,
      [
        id(),userId,-totalFee,
        "Solicitação de coleta em lote",
        "bulk-collection:"+crypto.createHash("sha256").update(userId+"|"+eligible.map(x=>x.id).sort().join("|")+"|"+String(scheduledFor||"")).digest("hex").slice(0,32),
        JSON.stringify({orderIds:eligible.map(x=>x.id),packages:totalPackages})
      ]
    );

    return {
      collections:created,
      totalPackages,
      totalFee,
      balance:Number(walletRes.rows[0].wallet_balance)
    };
  });
}

module.exports={
  registerPointClient,transitionCollection,initClientDb,createCustomerAccount,getCustomerAccount,updateCustomerProfile,
  listCustomerAddresses,createCustomerAddress,deleteCustomerAddress,createQuoteShare,getQuoteShare,findStoreByReferralCode,
  listPublicStores,listPickupStores,updateStorePickupSettings,getWallet,listWalletTransactions,creditWallet,debitWallet,
  createTopup,setTopupCheckout,getTopupByCheckoutId,getTopup,listTopups,markTopupPaid,updateTopupStatus,
  insertClientOrder,createClientOrderAndDebit,getClientOrderByBulkKey,listClientOrders,getClientOrder,choosePickupStore,createCollectionRequest,
  listCollections,getCollection,updateCollection,createPointEarning,listPointEarnings,referralStats,
  createConnection,listConnections,listBridgeConnections,getConnectionById,claimConnectionAuthorization,updateConnection,deleteConnection,importEcommerceOrder,listEcommerceOrders,
  getImportedOrder,linkImportedOrder,listClientOperations,createBulkCollectionsAndDebit,
  listClientsByStore
};
