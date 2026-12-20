const { Pool } = require("pg");
const {pricingLockSql} = require("./pricing_lock");

const DATABASE_URL = process.env.DATABASE_URL || "";
const pool = DATABASE_URL
  ? new Pool({
      connectionString: DATABASE_URL,
      ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false,
      max: 10,
      idleTimeoutMillis: 30000
    })
  : null;

function requireDb() {
  if (!pool) {
    const err = new Error("Banco de dados ainda não configurado.");
    err.code = "DB_NOT_CONFIGURED";
    throw err;
  }
  return pool;
}

async function initDb() {
  if (!pool) {
    console.warn("DATABASE_URL ausente: pedidos e pagamentos persistentes estão desativados.");
    return false;
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS stores (
      id UUID PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      legal_name TEXT,
      cnpj TEXT,
      phone TEXT,
      email TEXT,
      asaas_wallet_id TEXT,
      quote_origin_cep TEXT,
      operational_hub JSONB NOT NULL DEFAULT '{}'::jsonb,
      address JSONB NOT NULL DEFAULT '{}'::jsonb,
      commission_percent NUMERIC(6,3) NOT NULL DEFAULT 20,
      unit_type TEXT NOT NULL DEFAULT 'POINT' CHECK (unit_type IN ('POINT','HUB','MIXED')),
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE stores ADD COLUMN IF NOT EXISTS unit_type TEXT NOT NULL DEFAULT 'POINT';

    /* Cadastro comercial separado de pontos: nenhuma operação White Label é ativada aqui. */
    CREATE TABLE IF NOT EXISTS white_label_carriers (
      id UUID PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      brand_name TEXT NOT NULL,
      legal_name TEXT NOT NULL DEFAULT '',
      cnpj TEXT NOT NULL UNIQUE,
      admin_name TEXT NOT NULL,
      admin_email TEXT NOT NULL,
      admin_phone TEXT NOT NULL,
      base_city TEXT NOT NULL,
      base_state CHAR(2) NOT NULL,
      asaas_wallet_id TEXT,
      postal_fee_percent NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (postal_fee_percent BETWEEN 0 AND 50),
      postal_fee_fixed NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (postal_fee_fixed BETWEEN 0 AND 10000),
      integrated_commission_percent NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (integrated_commission_percent BETWEEN 0 AND 40),
      logo_url TEXT NOT NULL DEFAULT '',
      brand_primary TEXT NOT NULL DEFAULT '#d7083b',
      brand_secondary TEXT NOT NULL DEFAULT '#222638',
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status = 'DRAFT'),
      created_by UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT white_label_postal_fee_required CHECK (postal_fee_percent > 0 OR postal_fee_fixed > 0)
    );
    ALTER TABLE white_label_carriers ADD COLUMN IF NOT EXISTS operational_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS posting_pix BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE white_label_carriers ADD COLUMN IF NOT EXISTS operational_changed_by UUID;
    ALTER TABLE white_label_carriers ADD COLUMN IF NOT EXISTS operational_changed_at TIMESTAMPTZ;
    CREATE INDEX IF NOT EXISTS white_label_carriers_created_idx ON white_label_carriers(created_at DESC);

    CREATE TABLE IF NOT EXISTS app_users (
      id UUID PRIMARY KEY,
      store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('ADMIN','STORE_OWNER','STORE_CLERK','OPS')),
      active BOOLEAN NOT NULL DEFAULT TRUE,
      last_login_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS app_users_store_idx ON app_users(store_id);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id UUID PRIMARY KEY,
      user_id UUID,
      store_id UUID,
      user_email TEXT,
      action TEXT NOT NULL,
      entity_type TEXT,
      entity_id TEXT,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS audit_logs_store_idx ON audit_logs(store_id,created_at DESC);

    CREATE TABLE IF NOT EXISTS partner_accounts (
      email TEXT PRIMARY KEY,
      asaas_wallet_id TEXT,
      display_name TEXT,
      financial_status TEXT NOT NULL DEFAULT 'PENDING',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS freight_orders (
      id UUID PRIMARY KEY,
      store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
      partner_email TEXT NOT NULL,
      status TEXT NOT NULL,
      payment_method TEXT NOT NULL,
      payment_status TEXT NOT NULL,
      payment_provider TEXT,
      payment_checkout_id TEXT,
      payment_checkout_url TEXT,
      payment_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      payment_surcharge NUMERIC(12,2) NOT NULL DEFAULT 0,
      cash_remittance_amount NUMERIC(12,2) NOT NULL DEFAULT 0,

      sale_price NUMERIC(12,2) NOT NULL,
      addons_total NUMERIC(12,2) NOT NULL DEFAULT 0,
      customer_subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
      point_revenue_total NUMERIC(12,2) NOT NULL DEFAULT 0,
      postal_revenue_total NUMERIC(12,2) NOT NULL DEFAULT 0,
      provider_revenue_total NUMERIC(12,2) NOT NULL DEFAULT 0,
      hub_transfer_fee_per_package NUMERIC(12,2) NOT NULL DEFAULT 0,
      hub_transfer_total NUMERIC(12,2) NOT NULL DEFAULT 0,
      partner_commission NUMERIC(12,2) NOT NULL,
      postal_margin NUMERIC(12,2) NOT NULL,
      provider_cost NUMERIC(12,2) NOT NULL,

      postal_company_id INTEGER,
      carrier TEXT,
      service_name TEXT,
      deadline INTEGER,
      quote_token TEXT,

      sender JSONB NOT NULL,
      recipient JSONB NOT NULL,
      items JSONB NOT NULL,
      invoice_number TEXT,
      package_data JSONB NOT NULL,

      conect_cart_id TEXT,
      conect_package_id TEXT,
      tracking_code TEXT,
      label_a4_url TEXT,
      label_a6_url TEXT,
      declaration_url TEXT,
      public_tracking_url TEXT,
      shipment_volumes JSONB NOT NULL DEFAULT '[]'::jsonb,
      is_simulation BOOLEAN NOT NULL DEFAULT FALSE,

      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      paid_at TIMESTAMPTZ,
      shipped_at TIMESTAMPTZ
    );

    CREATE INDEX IF NOT EXISTS freight_orders_partner_created_idx
      ON freight_orders(partner_email, created_at DESC);

    CREATE INDEX IF NOT EXISTS freight_orders_checkout_idx
      ON freight_orders(payment_checkout_id);

    CREATE TABLE IF NOT EXISTS catalog_items (
      id UUID PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      item_type TEXT NOT NULL CHECK (item_type IN ('PRODUCT','SERVICE')),
      category TEXT NOT NULL DEFAULT 'OUTROS',
      name TEXT NOT NULL,
      description TEXT,
      unit_price NUMERIC(12,2) NOT NULL DEFAULT 0,
      cost_price NUMERIC(12,2) NOT NULL DEFAULT 0,
      track_stock BOOLEAN NOT NULL DEFAULT FALSE,
      point_share_percent NUMERIC(6,3) NOT NULL DEFAULT 100,
      postal_share_percent NUMERIC(6,3) NOT NULL DEFAULT 0,
      provider_share_percent NUMERIC(6,3) NOT NULL DEFAULT 0,
      external_provider TEXT,
      external_ref TEXT,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS partner_inventory (
      partner_email TEXT NOT NULL,
      item_id UUID NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
      quantity NUMERIC(12,3) NOT NULL DEFAULT 0,
      reserved_quantity NUMERIC(12,3) NOT NULL DEFAULT 0,
      min_quantity NUMERIC(12,3) NOT NULL DEFAULT 0,
      sale_price NUMERIC(12,2),
      average_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(partner_email,item_id)
    );

    CREATE TABLE IF NOT EXISTS inventory_movements (
      id UUID PRIMARY KEY,
      partner_email TEXT NOT NULL,
      item_id UUID NOT NULL REFERENCES catalog_items(id),
      movement_type TEXT NOT NULL,
      quantity NUMERIC(12,3) NOT NULL,
      reference_type TEXT,
      reference_id TEXT,
      note TEXT,
      lot_code TEXT,
      unit_cost NUMERIC(12,2),
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS inventory_movements_partner_idx
      ON inventory_movements(partner_email, created_at DESC);

    CREATE TABLE IF NOT EXISTS order_addons (
      id UUID PRIMARY KEY,
      order_id UUID NOT NULL REFERENCES freight_orders(id) ON DELETE CASCADE,
      item_id UUID REFERENCES catalog_items(id),
      item_code TEXT NOT NULL,
      item_type TEXT NOT NULL,
      item_name TEXT NOT NULL,
      quantity NUMERIC(12,3) NOT NULL,
      unit_price NUMERIC(12,2) NOT NULL,
      total_price NUMERIC(12,2) NOT NULL,
      point_revenue NUMERIC(12,2) NOT NULL DEFAULT 0,
      postal_revenue NUMERIC(12,2) NOT NULL DEFAULT 0,
      provider_revenue NUMERIC(12,2) NOT NULL DEFAULT 0,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS order_addons_order_idx ON order_addons(order_id);

    CREATE TABLE IF NOT EXISTS order_events (
      id UUID PRIMARY KEY,
      order_id UUID NOT NULL REFERENCES freight_orders(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS order_events_order_idx ON order_events(order_id,created_at);

    CREATE TABLE IF NOT EXISTS custody_scans (
      id UUID PRIMARY KEY,
      order_id UUID NOT NULL REFERENCES freight_orders(id) ON DELETE CASCADE,
      tracking_code TEXT NOT NULL,
      stage TEXT NOT NULL CHECK (stage IN ('RECEIVED_POINT','TRANSFERRED','RECEIVED_HUB','OUT_FOR_DELIVERY','DELIVERY_RECORDED')),
      actor_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      actor_store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
      idempotency_key TEXT NOT NULL,
      proof JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      UNIQUE(actor_user_id,idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS custody_scans_code_idx ON custody_scans(tracking_code,created_at DESC);
    CREATE INDEX IF NOT EXISTS custody_scans_order_idx ON custody_scans(order_id,created_at DESC);

    CREATE TABLE IF NOT EXISTS postal_route_tariffs (
      id UUID PRIMARY KEY,
      origin_city TEXT NOT NULL,
      destination_city TEXT NOT NULL,
      price NUMERIC(12,2) NOT NULL CHECK(price>0),
      deadline_days INTEGER NOT NULL CHECK(deadline_days BETWEEN 1 AND 30),
      estimated_operating_cost NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK(estimated_operating_cost>=0),
      active BOOLEAN NOT NULL DEFAULT TRUE,
      updated_by UUID,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(origin_city,destination_city)
    );
    CREATE TABLE IF NOT EXISTS postal_operating_costs (
      id UUID PRIMARY KEY,
      order_id UUID NOT NULL REFERENCES freight_orders(id) ON DELETE CASCADE,
      description TEXT NOT NULL,
      amount NUMERIC(12,2) NOT NULL CHECK(amount>0),
      actor_user_id UUID NOT NULL,
      idempotency_key UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS postal_operating_costs_order_idx ON postal_operating_costs(order_id);
    CREATE UNIQUE INDEX IF NOT EXISTS postal_operating_costs_idempotency_idx ON postal_operating_costs(actor_user_id,idempotency_key);

    CREATE TABLE IF NOT EXISTS credit_partners (
      id UUID PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      integration_mode TEXT NOT NULL DEFAULT 'MANUAL',
      api_base_url TEXT,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS credit_products (
      id UUID PRIMARY KEY,
      partner_id UUID NOT NULL REFERENCES credit_partners(id) ON DELETE CASCADE,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      min_amount NUMERIC(14,2),
      max_amount NUMERIC(14,2),
      point_commission_percent NUMERIC(6,3) NOT NULL DEFAULT 0,
      postal_commission_percent NUMERIC(6,3) NOT NULL DEFAULT 0,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS credit_proposals (
      id UUID PRIMARY KEY,
      store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
      user_id UUID,
      product_id UUID NOT NULL REFERENCES credit_products(id),
      applicant_name TEXT NOT NULL,
      applicant_document_hash TEXT,
      applicant_document_last4 TEXT,
      applicant_phone TEXT,
      requested_amount NUMERIC(14,2) NOT NULL,
      status TEXT NOT NULL DEFAULT 'LEAD',
      consent_at TIMESTAMPTZ NOT NULL,
      external_ref TEXT,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS credit_proposals_store_idx ON credit_proposals(store_id,created_at DESC);

    CREATE TABLE IF NOT EXISTS payment_webhook_events (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      event_type TEXT NOT NULL,
      checkout_id TEXT,
      payload JSONB NOT NULL,
      received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      processed_at TIMESTAMPTZ,
      processing_error TEXT
    );

    CREATE INDEX IF NOT EXISTS payment_webhook_pending_idx
      ON payment_webhook_events(provider, processed_at)
      WHERE processed_at IS NULL;
  `);

  await pool.query(`
    ALTER TABLE white_label_carriers ADD COLUMN IF NOT EXISTS integrated_commission_percent
      NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (integrated_commission_percent BETWEEN 0 AND 40);
    ALTER TABLE stores ADD COLUMN IF NOT EXISTS asaas_wallet_id TEXT;
    ALTER TABLE stores ADD COLUMN IF NOT EXISTS quote_origin_cep TEXT;
    ALTER TABLE stores ADD COLUMN IF NOT EXISTS operational_hub JSONB NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS addons_total NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS customer_subtotal NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS point_revenue_total NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS postal_revenue_total NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS provider_revenue_total NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS hub_transfer_fee_per_package NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS hub_transfer_total NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS store_id UUID REFERENCES stores(id) ON DELETE SET NULL;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS is_simulation BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS provider_payment_status TEXT NOT NULL DEFAULT 'PENDING';
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS provider_payment_ref TEXT;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS provider_payment_attempts INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS provider_payment_last_error TEXT;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS provider_payment_updated_at TIMESTAMPTZ;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS shipment_volumes JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE freight_orders ADD COLUMN IF NOT EXISTS price_locked_at TIMESTAMPTZ;
    ALTER TABLE partner_inventory ADD COLUMN IF NOT EXISTS sale_price NUMERIC(12,2);
    ALTER TABLE partner_inventory ADD COLUMN IF NOT EXISTS average_cost NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS lot_code TEXT;
    ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(12,2);
  `);

  // Pedidos de versões anteriores também devem permanecer congelados.
  await pool.query(`
    UPDATE freight_orders
       SET price_locked_at=COALESCE(shipped_at,NOW())
     WHERE price_locked_at IS NULL
       AND (shipped_at IS NOT NULL OR NULLIF(tracking_code,'') IS NOT NULL
            OR status IN ('LABEL_AVAILABLE','LABEL_AVAILABLE_SIMULATED'));
  `);

  // Migração idempotente, preservando pedidos históricos.
  await pool.query(pricingLockSql);
  // Conciliação única da compra já paga no painel. Exige correspondência de todas as referências.
  const reconciled=await pool.query(`WITH receipt AS (
    INSERT INTO order_events(id,order_id,event_type,title,detail)
      SELECT 'f51057bc-c81e-46f4-9974-cd70b8926f46',id,'PROVIDER_RECEIPT_VERIFIED',
      'Pagamento da postagem confirmado','Compra conferida no painel da transportadora. Aguardando emissão da etiqueta.'
      FROM freight_orders WHERE id='99beaaaf-f4de-4226-9668-0988d6dcf14a'
      AND conect_cart_id='197160' AND conect_package_id='278558' AND payment_status='PAID'
      AND NOT is_simulation AND status='PROVIDER_PAYMENT_PENDING'
      AND provider_payment_status='AWAITING_PROVIDER_CONFIRMATION'
      ON CONFLICT(id) DO NOTHING RETURNING order_id
    ) UPDATE freight_orders SET provider_payment_status='PAID_AWAITING_LABEL',
      provider_payment_last_error='Pagamento da postagem confirmado. Aguardando etiqueta e rastreio.'
      FROM receipt WHERE id=receipt.order_id AND provider_payment_status='AWAITING_PROVIDER_CONFIRMATION'`);
  if(reconciled.rowCount)console.info("PROVIDER_RECEIPT_VERIFIED",reconciled.rowCount);

  // Modelos de itens controlados pelo MASTER: inativos e sem preços
  // até configuração expressa; jamais criar receita/preço sem aprovação.
  await pool.query(`
    INSERT INTO catalog_items
      (id,code,item_type,category,name,description,unit_price,cost_price,track_stock,active)
    VALUES
      (gen_random_uuid(),'CAIXA_PEQUENA','PRODUCT','EMBALAGENS','Caixa pequena','Embalagem para postagem',0,0,TRUE,FALSE),
      (gen_random_uuid(),'CAIXA_MEDIA','PRODUCT','EMBALAGENS','Caixa média','Embalagem para postagem',0,0,TRUE,FALSE),
      (gen_random_uuid(),'CAIXA_GRANDE','PRODUCT','EMBALAGENS','Caixa grande','Embalagem para postagem',0,0,TRUE,FALSE),
      (gen_random_uuid(),'ENVELOPE_PLASTICO','PRODUCT','EMBALAGENS','Envelope plástico','Envelope para postagem',0,0,TRUE,FALSE),
      (gen_random_uuid(),'ENVELOPE_BOLHA','PRODUCT','EMBALAGENS','Envelope com bolha','Embalagem protetora',0,0,TRUE,FALSE),
      (gen_random_uuid(),'SERVICO_MANUSEIO','SERVICE','MANUSEIO','Serviço de manuseio','Preparação e manuseio da encomenda',0,0,FALSE,FALSE)
    ON CONFLICT (code) DO NOTHING
  `);

  return true;
}

async function ensurePartner(email, displayName = null) {
  const db = requireDb();
  await db.query(
    `INSERT INTO partner_accounts(email, display_name)
     VALUES ($1,$2)
     ON CONFLICT (email) DO UPDATE
       SET display_name = COALESCE(EXCLUDED.display_name, partner_accounts.display_name),
           updated_at = NOW()`,
    [email, displayName]
  );
  return getPartner(email);
}

async function getPartner(email) {
  const db = requireDb();
  const { rows } = await db.query(
    "SELECT * FROM partner_accounts WHERE email=$1 LIMIT 1",
    [email]
  );
  return rows[0] || null;
}

async function setPartnerWallet(email, walletId, status = "ACTIVE") {
  const db = requireDb();
  const { rows } = await db.query(
    `INSERT INTO partner_accounts(email, asaas_wallet_id, financial_status)
     VALUES ($1,$2,$3)
     ON CONFLICT (email) DO UPDATE
       SET asaas_wallet_id=EXCLUDED.asaas_wallet_id,
           financial_status=EXCLUDED.financial_status,
           updated_at=NOW()
     RETURNING *`,
    [email, walletId || null, status]
  );
  return rows[0];
}

async function insertOrder(order) {
  const db = requireDb();
  const { rows } = await db.query(
    `INSERT INTO freight_orders(
      id, store_id, partner_email, status, payment_method, payment_status, payment_provider,
      payment_amount, payment_surcharge, cash_remittance_amount,
      sale_price, addons_total, customer_subtotal,
      point_revenue_total, postal_revenue_total, provider_revenue_total,
      hub_transfer_fee_per_package, hub_transfer_total,
      partner_commission, postal_margin, provider_cost,
      postal_company_id, carrier, service_name, deadline, quote_token,
      sender, recipient, items, invoice_number, package_data, package_count
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,
      $8,$9,$10,
      $11,$12,$13,
      $14,$15,$16,
      $17,$18,
      $19,$20,$21,
      $22,$23,$24,$25,$26,
      $27::jsonb,$28::jsonb,$29::jsonb,$30,$31::jsonb,$32
    )
    RETURNING *`,
    [
      order.id, order.storeId || null, order.partnerEmail, order.status, order.paymentMethod, order.paymentStatus, order.paymentProvider || null,
      order.paymentAmount || 0, order.paymentSurcharge || 0, order.cashRemittanceAmount || 0,
      order.salePrice, order.addonsTotal || 0, order.customerSubtotal || order.salePrice || 0,
      order.pointRevenueTotal || order.partnerCommission || 0,
      order.postalRevenueTotal || order.postalMargin || 0,
      order.providerRevenueTotal || order.providerCost || 0,
      order.hubTransferFeePerPackage || 0,
      order.hubTransferTotal || 0,
      order.partnerCommission, order.postalMargin, order.providerCost,
      order.postalCompanyId || null, order.carrier || "", order.serviceName || "", order.deadline || 0, order.quoteToken,
      JSON.stringify(order.sender || {}), JSON.stringify(order.recipient || {}), JSON.stringify(order.items || []),
      order.invoiceNumber || "", JSON.stringify(order.packageData || {}),
      Math.max(1, Number(order.packageCount || order.packageData?.volumes?.length || 1))
    ]
  );
  return rows[0];
}

async function listOrdersScoped(scope = {}, limit = 100) {
  const db = requireDb();
  const params = [];
  const where = [];

  if (scope.storeId) {
    params.push(scope.storeId);
    where.push(`f.store_id=$${params.length}`);
  } else if (scope.partnerEmail) {
    params.push(scope.partnerEmail);
    where.push(`f.partner_email=$${params.length}`);
  }

  params.push(Math.max(1, Math.min(250, Number(limit) || 100)));
  const limitParam = "$" + params.length;

  const { rows } = await db.query(
    `SELECT f.*,s.name AS store_name,s.code AS store_code,
       COALESCE((
         SELECT jsonb_agg(to_jsonb(a) ORDER BY a.created_at)
         FROM order_addons a WHERE a.order_id=f.id
       ), '[]'::jsonb) AS addons,
       COALESCE((
         SELECT jsonb_agg(to_jsonb(e) ORDER BY e.created_at)
         FROM order_events e WHERE e.order_id=f.id
       ), '[]'::jsonb) AS events
     FROM freight_orders f
     LEFT JOIN stores s ON s.id=f.store_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY f.created_at DESC
     LIMIT ${limitParam}`,
    params
  );
  return rows;
}

async function listOrders(partnerEmail, limit = 100) {
  return listOrdersScoped({ partnerEmail }, limit);
}

// Só corrige cadastro de pedidos sem envio remoto confirmado: jamais altera preço ou pagamento.
async function updateOrderShippingParties(id, scope, sender, recipient, invoice=null) {
  const storeId=scope?.storeId||null;
  const {rows}=await requireDb().query(`
    UPDATE freight_orders SET
      sender=$3::jsonb, recipient=$4::jsonb, updated_at=NOW(),
      invoice_number=COALESCE($5::text,invoice_number),
      package_data=CASE WHEN $5::text IS NULL THEN package_data ELSE
        jsonb_set(package_data,'{fiscalDocument}',jsonb_build_object('type','NFE','key',$5::text,'source','USER_SUPPLIED')) END
    WHERE id=$1
      AND ($2::uuid IS NULL OR store_id=$2::uuid)
      AND status IN ('SHIPMENT_ERROR','PROVIDER_PAYMENT_PENDING','PAYMENT_SETUP_PENDING','PARTNER_FINANCIAL_SETUP_REQUIRED')
      AND conect_cart_id IS NULL AND conect_package_id IS NULL
      AND tracking_code IS NULL AND shipped_at IS NULL
      AND NULLIF(label_a4_url,'') IS NULL
      AND NULLIF(label_a6_url,'') IS NULL
      AND COALESCE(provider_payment_status,'') <> 'PROCESSING'
      AND ($5::text IS NULL OR (payment_status='PAID' AND status='PROVIDER_PAYMENT_PENDING'
        AND provider_payment_status='REJECTED_INPUT' AND NOT is_simulation
        AND NULLIF(invoice_number,'') IS NULL AND NULLIF(provider_payment_ref,'') IS NULL
        AND package_count=1 AND shipment_volumes='[]'::jsonb
        AND NULLIF(package_data#>>'{fiscalDocument,key}','') IS NULL))
    RETURNING id,store_id,status,updated_at
  `,[id,storeId,JSON.stringify(sender),JSON.stringify(recipient),invoice]);
  return rows[0]||null;
}

async function getOrder(id, scope = null) {
  const db = requireDb();
  const params = [id];
  let sql = `SELECT f.*,s.name AS store_name,s.code AS store_code,
    COALESCE((
      SELECT jsonb_agg(to_jsonb(a) ORDER BY a.created_at)
      FROM order_addons a WHERE a.order_id=f.id
    ), '[]'::jsonb) AS addons,
    COALESCE((
      SELECT jsonb_agg(to_jsonb(e) ORDER BY e.created_at)
      FROM order_events e WHERE e.order_id=f.id
    ), '[]'::jsonb) AS events
    FROM freight_orders f LEFT JOIN stores s ON s.id=f.store_id WHERE f.id=$1`;

  if (typeof scope === "string") {
    params.push(scope);
    sql += ` AND f.partner_email=$${params.length}`;
  } else if (scope?.storeId) {
    params.push(scope.storeId);
    sql += ` AND f.store_id=$${params.length}`;
  } else if (scope?.partnerEmail) {
    params.push(scope.partnerEmail);
    sql += ` AND f.partner_email=$${params.length}`;
  }

  sql += " LIMIT 1";
  const { rows } = await db.query(sql, params);
  return rows[0] || null;
}

async function getOrderByCheckoutId(checkoutId) {
  const db = requireDb();
  const { rows } = await db.query(
    "SELECT * FROM freight_orders WHERE payment_checkout_id=$1 ORDER BY created_at DESC LIMIT 1",
    [checkoutId]
  );
  return rows[0] || null;
}

async function findOrderByTrackingCode(trackingCode) {
  const db = requireDb();
  const code = String(trackingCode || "").trim();
  if (!code) return null;
  const { rows } = await db.query(
    `SELECT f.*,s.name AS store_name,s.code AS store_code
       FROM freight_orders f
       LEFT JOIN stores s ON s.id=f.store_id
      WHERE f.tracking_code=$1
         OR EXISTS (
           SELECT 1
             FROM jsonb_array_elements(COALESCE(f.shipment_volumes,'[]'::jsonb)) AS v
            WHERE COALESCE(v->>'trackingCode',v->>'tracking_code')=$1
         )
      ORDER BY f.created_at DESC
      LIMIT 1`,
    [code]
  );
  return rows[0] || null;
}

// A API de um provedor usa credenciais compartilhadas do master. Antes de
// consultar qualquer ID, etiqueta ou rastreio, verificar a titularidade no
// nosso banco — nunca confiar em um identificador enviado pelo navegador.
async function findOrderByProviderReference(kind, value, scope) {
  const db = requireDb();
  const reference = String(value || "").trim();
  if (!reference || reference.length > 2048) return null;
  const fields = {
    cart: `f.conect_cart_id=$1`,
    package: `(f.conect_package_id=$1 OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(f.shipment_volumes,'[]'::jsonb)) v
      WHERE v->>'packageId'=$1))`,
    tracking: `(f.tracking_code=$1 OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(f.shipment_volumes,'[]'::jsonb)) v
      WHERE COALESCE(v->>'trackingCode',v->>'tracking_code')=$1))`,
    document: `($1 IN (f.label_a4_url,f.label_a6_url,f.declaration_url) OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(f.shipment_volumes,'[]'::jsonb)) v
      WHERE $1 IN (v->>'labelA4Url',v->>'labelA6Url',v->>'declarationUrl')))`
  };
  if (!Object.hasOwn(fields,kind)) return null;
  const params=[reference];
  let filter="";
  if (scope?.storeId) { params.push(scope.storeId); filter=` AND f.store_id=$${params.length}`; }
  else if (scope?.partnerEmail) { params.push(scope.partnerEmail); filter=` AND f.partner_email=$${params.length}`; }
  else if (!scope || scope.global!==true) return null;
  const {rows}=await db.query(
    `SELECT f.id,f.store_id FROM freight_orders f WHERE ${fields[kind]}${filter} ORDER BY f.created_at DESC LIMIT 1`,
    params
  );
  return rows[0]||null;
}


async function setCheckout(id, { checkoutId, checkoutUrl, paymentAmount, surcharge, status = "PAYMENT_PENDING", paymentStatus = "PENDING" }) {
  const db = requireDb();
  const { rows } = await db.query(
    `UPDATE freight_orders SET
       payment_checkout_id=$2,
       payment_checkout_url=$3,
       payment_amount=$4,
       payment_surcharge=$5,
       status=$6,
       payment_status=$7,
       updated_at=NOW()
     WHERE id=$1
     RETURNING *`,
    [id, checkoutId, checkoutUrl, paymentAmount, surcharge, status, paymentStatus]
  );
  return rows[0] || null;
}

async function markPaid(id, status = "PAID_WAITING_SHIPMENT") {
  const db = requireDb();
  const { rows } = await db.query(
    `UPDATE freight_orders SET
       payment_status='PAID',
       status=$2,
       paid_at=COALESCE(paid_at,NOW()),
       updated_at=NOW()
     WHERE id=$1
     RETURNING *`,
    [id, status]
  );
  return rows[0] || null;
}

async function updateStatus(id, status, paymentStatus = null) {
  const db = requireDb();
  const { rows } = await db.query(
    `UPDATE freight_orders SET
       status=$2,
       payment_status=COALESCE($3,payment_status),
       updated_at=NOW()
     WHERE id=$1
     RETURNING *`,
    [id, status, paymentStatus]
  );
  return rows[0] || null;
}

async function updateProviderPayment(id, {status, ref=null, error=null, incrementAttempt=false} = {}) {
  const db = requireDb();
  const { rows } = await db.query(
    `UPDATE freight_orders SET
       provider_payment_status=COALESCE($2,provider_payment_status),
       provider_payment_ref=COALESCE($3,provider_payment_ref),
       provider_payment_last_error=$4,
       provider_payment_attempts=provider_payment_attempts + CASE WHEN $5 THEN 1 ELSE 0 END,
       provider_payment_updated_at=NOW(),
       updated_at=NOW()
     WHERE id=$1
     RETURNING *`,
    [id,status||null,ref||null,error||null,Boolean(incrementAttempt)]
  );
  return rows[0] || null;
}

async function listProviderPaymentRetryCandidates(limit = 20) {
  const db = requireDb();
  const { rows } = await db.query(
    `SELECT f.*
       FROM freight_orders f
      WHERE f.payment_status='PAID'
        AND f.status IN ('PAID_WAITING_SHIPMENT','PAYMENT_CONFIRMED','SHIPMENT_ERROR','PROVIDER_PAYMENT_PENDING')
        AND (
          f.provider_payment_status='AWAITING_FUNDS'
          OR (f.provider_payment_status='PENDING' AND f.provider_payment_attempts=0)
        )
        AND f.conect_cart_id IS NULL
        AND f.conect_package_id IS NULL
        AND f.provider_payment_attempts < 20
        AND COALESCE(f.provider_payment_updated_at,f.updated_at,f.created_at) < NOW() - INTERVAL '20 seconds'
      ORDER BY COALESCE(f.provider_payment_updated_at,f.updated_at,f.created_at) ASC
      LIMIT $1`,
    [Math.max(1, Math.min(100, Number(limit) || 20))]
  );
  return rows;
}

async function providerPaymentSummary() {
  const db = requireDb();
  const { rows } = await db.query(
    `SELECT
       COUNT(*) FILTER (WHERE payment_status='PAID' AND provider_payment_status='AWAITING_FUNDS')::int AS awaiting_funds,
       COUNT(*) FILTER (WHERE payment_status='PAID' AND provider_payment_status='AWAITING_PROVIDER_CONFIRMATION')::int AS awaiting_provider,
       COUNT(*) FILTER (WHERE payment_status='PAID' AND provider_payment_status='ERROR')::int AS provider_errors,
       COUNT(*) FILTER (WHERE provider_payment_status='PAID')::int AS provider_paid
     FROM freight_orders`
  );
  return rows[0] || {};
}

async function saveProviderPendingShipment(id, shipment) {
  const db = requireDb();
  const { rows } = await db.query(
    `UPDATE freight_orders SET
       status='PROVIDER_PAYMENT_PENDING',
       conect_cart_id=COALESCE($2,conect_cart_id),
       conect_package_id=COALESCE($3,conect_package_id),
       tracking_code=COALESCE(NULLIF($4,''),tracking_code),
       label_a4_url=COALESCE(NULLIF($5,''),label_a4_url),
       label_a6_url=COALESCE(NULLIF($6,''),label_a6_url),
       declaration_url=COALESCE(NULLIF($7,''),declaration_url),
       public_tracking_url=COALESCE(NULLIF($8,''),public_tracking_url),
       shipment_volumes=CASE WHEN $9::jsonb='[]'::jsonb THEN shipment_volumes ELSE $9::jsonb END,
       updated_at=NOW()
     WHERE id=$1
     RETURNING *`,
    [
      id,
      shipment.cartId || null,
      shipment.packageId || null,
      shipment.trackingCode || "",
      shipment.labelA4Url || "",
      shipment.labelA6Url || "",
      shipment.declarationUrl || "",
      shipment.publicTrackingUrl || "",
      JSON.stringify(shipment.volumes || [])
    ]
  );
  return rows[0] || null;
}

async function saveShipment(id, shipment) {
  const db = requireDb();
  const { rows } = await db.query(
    `UPDATE freight_orders SET
       status='LABEL_AVAILABLE',
       conect_cart_id=$2,
       conect_package_id=$3,
       tracking_code=$4,
       label_a4_url=$5,
       label_a6_url=$6,
       declaration_url=$7,
       public_tracking_url=$8,
       shipment_volumes=$9::jsonb,
       provider_payment_status='PAID',
       provider_payment_ref=COALESCE(provider_payment_ref,$2,$3),
       provider_payment_last_error=NULL,
       provider_payment_updated_at=NOW(),
       shipped_at=NOW(),
       updated_at=NOW()
     WHERE id=$1
     RETURNING *`,
    [
      id,
      shipment.cartId || null,
      shipment.packageId || null,
      shipment.trackingCode || "",
      shipment.labelA4Url || "",
      shipment.labelA6Url || "",
      shipment.declarationUrl || "",
      shipment.publicTrackingUrl || "",
      JSON.stringify(shipment.volumes || [])
    ]
  );
  return rows[0] || null;
}

async function listProviderConfirmationCandidates(limit = 20) {
  const db = requireDb();
  const { rows } = await db.query(
    `SELECT f.*
       FROM freight_orders f
      WHERE f.payment_status='PAID'
        AND f.provider_payment_status IN ('AWAITING_PROVIDER_CONFIRMATION','AWAITING_FUNDS','PAID_AWAITING_LABEL') AND f.status='PROVIDER_PAYMENT_PENDING'
        AND f.conect_cart_id IS NOT NULL
        AND COALESCE(f.provider_payment_updated_at,f.updated_at,f.created_at) < NOW() - INTERVAL '1 minute'
      ORDER BY COALESCE(f.provider_payment_updated_at,f.updated_at,f.created_at) ASC
      LIMIT $1`,
    [Math.max(1, Math.min(100, Number(limit) || 20))]
  );
  return rows;
}

async function listCatalogItems({ itemType = null, activeOnly = true } = {}) {
  const db = requireDb();
  const params = [];
  const where = [];
  if (itemType) {
    params.push(itemType);
    where.push(`item_type=${params.length}`);
  }
  if (activeOnly) where.push("active=TRUE");
  const { rows } = await db.query(
    `SELECT * FROM catalog_items ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY category,name`,
    params
  );
  return rows;
}

async function getCatalogItemByCode(code) {
  const db = requireDb();
  const { rows } = await db.query(
    "SELECT * FROM catalog_items WHERE code=$1 LIMIT 1",
    [code]
  );
  return rows[0] || null;
}

async function upsertCatalogItem(item) {
  const db = requireDb();
  const id = item.id || require("crypto").randomUUID();
  const { rows } = await db.query(
    `INSERT INTO catalog_items(
      id,code,item_type,category,name,description,unit_price,cost_price,track_stock,
      point_share_percent,postal_share_percent,provider_share_percent,
      external_provider,external_ref,active,metadata
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb)
    ON CONFLICT (code) DO UPDATE SET
      item_type=EXCLUDED.item_type,
      category=EXCLUDED.category,
      name=EXCLUDED.name,
      description=EXCLUDED.description,
      unit_price=EXCLUDED.unit_price,
      cost_price=EXCLUDED.cost_price,
      track_stock=EXCLUDED.track_stock,
      point_share_percent=EXCLUDED.point_share_percent,
      postal_share_percent=EXCLUDED.postal_share_percent,
      provider_share_percent=EXCLUDED.provider_share_percent,
      external_provider=EXCLUDED.external_provider,
      external_ref=EXCLUDED.external_ref,
      active=EXCLUDED.active,
      metadata=EXCLUDED.metadata,
      updated_at=NOW()
    RETURNING *`,
    [
      id,
      item.code,
      item.itemType,
      item.category || "OUTROS",
      item.name,
      item.description || "",
      item.unitPrice || 0,
      item.costPrice || 0,
      Boolean(item.trackStock),
      item.pointSharePercent ?? 100,
      item.postalSharePercent ?? 0,
      item.providerSharePercent ?? 0,
      item.externalProvider || null,
      item.externalRef || null,
      item.active !== false,
      JSON.stringify(item.metadata || {})
    ]
  );
  return rows[0];
}

async function getPartnerCatalog(partnerEmail) {
  const db = requireDb();
  const { rows } = await db.query(
    `SELECT
       c.*,
       COALESCE(i.quantity,0) AS stock_quantity,
       COALESCE(i.reserved_quantity,0) AS reserved_quantity,
       COALESCE(i.min_quantity,0) AS min_quantity,
       c.unit_price AS effective_unit_price,
       COALESCE(i.average_cost,0) AS average_cost,
       (COALESCE(i.quantity,0)-COALESCE(i.reserved_quantity,0)) AS available_quantity
     FROM catalog_items c
     LEFT JOIN partner_inventory i
       ON i.item_id=c.id AND i.partner_email=$1
     WHERE c.active=TRUE
     ORDER BY c.item_type,c.category,c.name`,
    [partnerEmail]
  );
  return rows;
}

async function setInventory(partnerEmail, itemId, quantity, minQuantity = 0, note = "Ajuste de estoque", salePrice = null) {
  const db = requireDb();
  await db.query("BEGIN");
  try {
    const { rows } = await db.query(
      `INSERT INTO partner_inventory(partner_email,item_id,quantity,min_quantity,sale_price)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (partner_email,item_id) DO UPDATE
         SET quantity=EXCLUDED.quantity,
             min_quantity=EXCLUDED.min_quantity,
             sale_price=COALESCE(EXCLUDED.sale_price,partner_inventory.sale_price),
             updated_at=NOW()
       RETURNING *`,
      [partnerEmail,itemId,quantity,minQuantity,salePrice]
    );
    await db.query(
      `INSERT INTO inventory_movements(
        id,partner_email,item_id,movement_type,quantity,reference_type,reference_id,note
      ) VALUES ($1,$2,$3,'ADJUSTMENT',$4,'MANUAL',NULL,$5)`,
      [require("crypto").randomUUID(),partnerEmail,itemId,quantity,note]
    );
    await db.query("COMMIT");
    return rows[0];
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function receiveInventory(partnerEmail, itemId, quantity, note = "Recebimento de produtos", salePrice = null, unitCost = 0, lotCode = null) {
  const db = requireDb();
  await db.query("BEGIN");
  try {
    const { rows } = await db.query(
      `INSERT INTO partner_inventory(partner_email,item_id,quantity,sale_price,average_cost)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (partner_email,item_id) DO UPDATE
         SET average_cost=CASE
               WHEN partner_inventory.quantity + EXCLUDED.quantity > 0
               THEN ((partner_inventory.quantity * partner_inventory.average_cost) + (EXCLUDED.quantity * EXCLUDED.average_cost))
                    / (partner_inventory.quantity + EXCLUDED.quantity)
               ELSE partner_inventory.average_cost
             END,
             quantity=partner_inventory.quantity + EXCLUDED.quantity,
             sale_price=COALESCE(EXCLUDED.sale_price,partner_inventory.sale_price),
             updated_at=NOW()
       RETURNING *`,
      [partnerEmail,itemId,quantity,salePrice,Number(unitCost||0)]
    );
    await db.query(
      `INSERT INTO inventory_movements(
        id,partner_email,item_id,movement_type,quantity,reference_type,note,lot_code,unit_cost
      ) VALUES ($1,$2,$3,'IN',$4,'RECEIPT',$5,$6,$7)`,
      [require("crypto").randomUUID(),partnerEmail,itemId,quantity,note,lotCode||null,Number(unitCost||0)]
    );
    await db.query("COMMIT");
    return rows[0];
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function insertOrderAddons(orderId, partnerEmail, addons) {
  const db = requireDb();
  if (!Array.isArray(addons) || !addons.length) return [];
  const inserted = [];
  await db.query("BEGIN");
  try {
    for (const addon of addons) {
      const { rows } = await db.query(
        `INSERT INTO order_addons(
          id,order_id,item_id,item_code,item_type,item_name,quantity,unit_price,total_price,
          point_revenue,postal_revenue,provider_revenue,metadata
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)
        RETURNING *`,
        [
          require("crypto").randomUUID(),
          orderId,
          addon.itemId || null,
          addon.itemCode,
          addon.itemType,
          addon.itemName,
          addon.quantity,
          addon.unitPrice,
          addon.totalPrice,
          addon.pointRevenue,
          addon.postalRevenue,
          addon.providerRevenue,
          JSON.stringify(addon.metadata || {})
        ]
      );
      inserted.push(rows[0]);

      if (addon.trackStock && addon.itemId) {
        const lock = await db.query(
          `SELECT quantity,reserved_quantity FROM partner_inventory
           WHERE partner_email=$1 AND item_id=$2
           FOR UPDATE`,
          [partnerEmail,addon.itemId]
        );
        const inv = lock.rows[0];
        const available = Number(inv?.quantity || 0) - Number(inv?.reserved_quantity || 0);
        if (!inv || available < Number(addon.quantity)) {
          throw new Error(`Estoque insuficiente para ${addon.itemName}.`);
        }
        await db.query(
          `UPDATE partner_inventory
           SET reserved_quantity=reserved_quantity+$3, updated_at=NOW()
           WHERE partner_email=$1 AND item_id=$2`,
          [partnerEmail,addon.itemId,addon.quantity]
        );
        await db.query(
          `INSERT INTO inventory_movements(
            id,partner_email,item_id,movement_type,quantity,reference_type,reference_id,note
          ) VALUES ($1,$2,$3,'RESERVE',$4,'ORDER',$5,'Reserva para venda')`,
          [require("crypto").randomUUID(),partnerEmail,addon.itemId,addon.quantity,orderId]
        );
      }
    }
    await db.query("COMMIT");
    return inserted;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function getOrderAddons(orderId) {
  const db = requireDb();
  const { rows } = await db.query(
    "SELECT * FROM order_addons WHERE order_id=$1 ORDER BY created_at",
    [orderId]
  );
  return rows;
}

async function claimCheckout(order,status,owner){
  const client=await requireDb().connect();
  try{
    await client.query("BEGIN");
    const paid=!["PAYMENT_CANCELED","PAYMENT_EXPIRED"].includes(status);
    const {rows}=await client.query(`UPDATE freight_orders SET payment_status=$4,status=$3,
      paid_at=CASE WHEN $4='PAID' THEN COALESCE(paid_at,now()) ELSE paid_at END,updated_at=now()
      WHERE id=$1 AND payment_checkout_id=$2 AND payment_status='PENDING'
      AND status IN ('PAYMENT_PENDING','CASH_REMITTANCE_PAYMENT_PENDING')
      AND NOT is_simulation AND conect_cart_id IS NULL AND conect_package_id IS NULL
      RETURNING *`,[order.id,order.payment_checkout_id,status,paid?"PAID":status.slice(8)]);
    if(rows[0]&&rows[0].payment_method!=="DINHEIRO")await (paid?consumeOrderInventory:releaseOrderInventory)(order.id,owner,client);
    await client.query("COMMIT");
    return rows[0];
  }catch(e){await client.query("ROLLBACK");throw e;}
  finally{client.release();}
}

async function consumeOrderInventory(orderId, partnerEmail, transaction=null) {
  const db = transaction||requireDb();
  const addons = (await db.query("SELECT * FROM order_addons WHERE order_id=$1",[orderId])).rows;
  if(!transaction)await db.query("BEGIN");
  try {
    for (const addon of addons.filter(a => a.item_id)) {
      const { rows } = await db.query(
        "SELECT track_stock FROM catalog_items WHERE id=$1",
        [addon.item_id]
      );
      if (!rows[0]?.track_stock) continue;
      await db.query(
        `UPDATE partner_inventory SET
         quantity=quantity-$3,
         reserved_quantity=GREATEST(0,reserved_quantity-$3),
         updated_at=NOW()
         WHERE partner_email=$1 AND item_id=$2`,
        [partnerEmail,addon.item_id,addon.quantity]
      );
      await db.query(
        `INSERT INTO inventory_movements(
          id,partner_email,item_id,movement_type,quantity,reference_type,reference_id,note
        ) VALUES ($1,$2,$3,'OUT',$4,'ORDER',$5,'Venda confirmada')`,
        [require("crypto").randomUUID(),partnerEmail,addon.item_id,addon.quantity,orderId]
      );
    }
    if(!transaction)await db.query("COMMIT");
  } catch (error) {
    if(!transaction)await db.query("ROLLBACK");
    throw error;
  }
}

async function releaseOrderInventory(orderId, partnerEmail, transaction=null) {
  const db = transaction||requireDb();
  const addons = (await db.query("SELECT * FROM order_addons WHERE order_id=$1",[orderId])).rows;
  if(!transaction)await db.query("BEGIN");
  try {
    for (const addon of addons.filter(a => a.item_id)) {
      const { rows } = await db.query(
        "SELECT track_stock FROM catalog_items WHERE id=$1",
        [addon.item_id]
      );
      if (!rows[0]?.track_stock) continue;
      await db.query(
        `UPDATE partner_inventory SET
         reserved_quantity=GREATEST(0,reserved_quantity-$3),
         updated_at=NOW()
         WHERE partner_email=$1 AND item_id=$2`,
        [partnerEmail,addon.item_id,addon.quantity]
      );
      await db.query(
        `INSERT INTO inventory_movements(
          id,partner_email,item_id,movement_type,quantity,reference_type,reference_id,note
        ) VALUES ($1,$2,$3,'RELEASE',$4,'ORDER',$5,'Reserva liberada')`,
        [require("crypto").randomUUID(),partnerEmail,addon.item_id,addon.quantity,orderId]
      );
    }
    if(!transaction)await db.query("COMMIT");
  } catch (error) {
    if(!transaction)await db.query("ROLLBACK");
    throw error;
  }
}

async function findUserByEmail(email) {
  const db = requireDb();
  const { rows } = await db.query(
    `SELECT u.*, s.name AS store_name, s.code AS store_code, s.commission_percent AS store_commission_percent,
            s.active AS store_active
     FROM app_users u
     LEFT JOIN stores s ON s.id=u.store_id
     WHERE LOWER(u.email)=LOWER($1)
     LIMIT 1`,
    [email]
  );
  return rows[0] || null;
}

async function getUserById(id) {
  const db = requireDb();
  const { rows } = await db.query(
    `SELECT u.*, s.name AS store_name, s.code AS store_code, s.commission_percent AS store_commission_percent,
            s.active AS store_active
     FROM app_users u
     LEFT JOIN stores s ON s.id=u.store_id
     WHERE u.id=$1 LIMIT 1`,
    [id]
  );
  return rows[0] || null;
}

async function createUser(user) {
  const db = requireDb();
  const id = user.id || require("crypto").randomUUID();
  const { rows } = await db.query(
    `INSERT INTO app_users(id,store_id,email,name,password_hash,role,active)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (email) DO UPDATE SET
       store_id=EXCLUDED.store_id,
       name=EXCLUDED.name,
       password_hash=CASE WHEN EXCLUDED.password_hash<>'' THEN EXCLUDED.password_hash ELSE app_users.password_hash END,
       role=EXCLUDED.role,
       active=EXCLUDED.active,
       updated_at=NOW()
     RETURNING *`,
    [id,user.storeId||null,String(user.email).toLowerCase(),user.name,user.passwordHash,user.role,user.active!==false]
  );
  return rows[0];
}

async function updateUser(id, patch) {
  const db = requireDb();
  const current = await getUserById(id);
  if (!current) return null;
  const { rows } = await db.query(
    `UPDATE app_users SET
       store_id=$2,
       name=$3,
       password_hash=$4,
       role=$5,
       active=$6,
       updated_at=NOW()
     WHERE id=$1
     RETURNING id,store_id,email,name,role,active,updated_at`,
    [
      id,
      patch.storeId !== undefined ? patch.storeId : current.store_id,
      patch.name ?? current.name,
      patch.passwordHash || current.password_hash,
      patch.role ?? current.role,
      patch.active ?? current.active
    ]
  );
  return rows[0] || null;
}

async function listUsers() {
  const db = requireDb();
  const { rows } = await db.query(
    `SELECT u.id,u.store_id,u.email,u.name,u.role,u.active,u.last_login_at,u.created_at,
            s.name AS store_name,s.code AS store_code
     FROM app_users u LEFT JOIN stores s ON s.id=u.store_id
     ORDER BY u.created_at DESC`
  );
  return rows;
}

async function deleteUser(id) {
  const db = requireDb();
  const { rows } = await db.query(
    `DELETE FROM app_users
      WHERE id=$1
      RETURNING id,store_id,email,name,role,active`,
    [id]
  );
  return rows[0] || null;
}

async function listStoreUsers(storeId) {
  const db = requireDb();
  const { rows } = await db.query(
    `SELECT id,store_id,email,name,role,active,last_login_at,created_at,updated_at
       FROM app_users
      WHERE store_id=$1
        AND role='STORE_CLERK'
      ORDER BY name,email`,
    [storeId]
  );
  return rows;
}

async function touchUserLogin(id) {
  const db = requireDb();
  await db.query("UPDATE app_users SET last_login_at=NOW(),updated_at=NOW() WHERE id=$1",[id]);
}

async function listWhiteLabelCarriers(){
  const {rows}=await requireDb().query(
    "SELECT * FROM white_label_carriers ORDER BY created_at DESC,id"
  );
  return rows;
}
async function getWhiteLabelCarrier(id){
  const {rows}=await requireDb().query(
    "SELECT * FROM white_label_carriers WHERE id=$1 LIMIT 1",[id]
  );
  return rows[0]||null;
}
async function createWhiteLabelCarrier(carrier,adminUserId){
  const {rows}=await requireDb().query(
    `INSERT INTO white_label_carriers (
       id,code,brand_name,legal_name,cnpj,admin_name,admin_email,admin_phone,
       base_city,base_state,asaas_wallet_id,postal_fee_percent,postal_fee_fixed,
       logo_url,brand_primary,brand_secondary,notes,integrated_commission_percent,status,created_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'DRAFT',$19
     ) RETURNING *`,
    [require("crypto").randomUUID(),carrier.code,carrier.brandName,carrier.legalName,carrier.cnpj,
     carrier.adminName,carrier.adminEmail,carrier.adminPhone,carrier.baseCity,carrier.baseState,
     carrier.asaasWalletId||null,carrier.postalFeePercent,carrier.postalFeeFixed,carrier.logoUrl,
     carrier.brandPrimary,carrier.brandSecondary,carrier.notes,carrier.integratedCommissionPercent,adminUserId||null]
  );
  return rows[0];
}
async function updateWhiteLabelCarrier(id,carrier){
  const {rows}=await requireDb().query(
    `UPDATE white_label_carriers SET
       code=$2,brand_name=$3,legal_name=$4,cnpj=$5,
       admin_name=$6,admin_email=$7,admin_phone=$8,
       base_city=$9,base_state=$10,asaas_wallet_id=$11,
       postal_fee_percent=$12,postal_fee_fixed=$13,
       logo_url=$14,brand_primary=$15,brand_secondary=$16,notes=$17,
        external_wallet_proof=CASE WHEN asaas_wallet_id IS NOT DISTINCT FROM $11
          AND cnpj=$5 THEN external_wallet_proof ELSE NULL END,
        posting_pix=posting_pix AND asaas_wallet_id IS NOT DISTINCT FROM $11
          AND integrated_commission_percent=$18 AND cnpj=$5,
        integrated_commission_percent=$18,
       updated_at=NOW()
     WHERE id=$1 AND status='DRAFT' RETURNING *`,
    [id,carrier.code,carrier.brandName,carrier.legalName,carrier.cnpj,
     carrier.adminName,carrier.adminEmail,carrier.adminPhone,carrier.baseCity,carrier.baseState,
     carrier.asaasWalletId||null,carrier.postalFeePercent,carrier.postalFeeFixed,carrier.logoUrl,
     carrier.brandPrimary,carrier.brandSecondary,carrier.notes,carrier.integratedCommissionPercent]
  );
  return rows[0]||null;
}

async function createStore(store) {
  const db = requireDb();
  const id = store.id || require("crypto").randomUUID();
  const { rows } = await db.query(
    `INSERT INTO stores(id,code,name,legal_name,cnpj,phone,email,asaas_wallet_id,quote_origin_cep,operational_hub,address,commission_percent,active,unit_type)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14)
     RETURNING *`,
    [id,store.code,store.name,store.legalName||"",store.cnpj||"",store.phone||"",store.email||"",store.asaasWalletId||null,
     store.quoteOriginCep||null,JSON.stringify(store.operationalHub||{}),JSON.stringify(store.address||{}),store.commissionPercent??20,store.active!==false,store.unitType||'POINT']
  );
  return rows[0];
}

async function updateStore(id, patch) {
  const db = requireDb();
  const current = await getStore(id);
  if (!current) return null;
  const { rows } = await db.query(
    `UPDATE stores SET
      code=$2,name=$3,legal_name=$4,cnpj=$5,phone=$6,email=$7,asaas_wallet_id=$8,quote_origin_cep=$9,operational_hub=$10::jsonb,address=$11::jsonb,
      commission_percent=$12,active=$13,unit_type=$14,updated_at=NOW()
     WHERE id=$1 RETURNING *`,
    [
      id,
      patch.code ?? current.code,
      patch.name ?? current.name,
      patch.legalName ?? current.legal_name,
      patch.cnpj ?? current.cnpj,
      patch.phone ?? current.phone,
      patch.email ?? current.email,
      patch.asaasWalletId ?? current.asaas_wallet_id ?? null,
      patch.quoteOriginCep !== undefined ? (patch.quoteOriginCep || null) : (current.quote_origin_cep || null),
      JSON.stringify(patch.operationalHub ?? current.operational_hub ?? {}),
      JSON.stringify(patch.address ?? current.address ?? {}),
      patch.commissionPercent ?? Number(current.commission_percent),
      patch.active ?? current.active,
      patch.unitType ?? current.unit_type ?? 'POINT'
    ]
  );
  return rows[0] || null;
}

async function getStore(id) {
  const db = requireDb();
  const { rows } = await db.query("SELECT * FROM stores WHERE id=$1 LIMIT 1",[id]);
  return rows[0] || null;
}

async function findStoreForQuoteOrigin(actualCep) {
  const db = requireDb();
  const cep = String(actualCep || "").replace(/\D/g,"");
  if (cep.length !== 8) return null;
  const { rows } = await db.query(
    `SELECT *
       FROM stores
      WHERE active=TRUE AND unit_type IN ('POINT','MIXED')
        AND (
          regexp_replace(COALESCE(address->>'cep',''),'\\D','','g')=$1
          OR LEFT(regexp_replace(COALESCE(address->>'cep',''),'\\D','','g'),5)=LEFT($1,5)
        )
      ORDER BY CASE WHEN regexp_replace(COALESCE(address->>'cep',''),'\\D','','g')=$1 THEN 0 ELSE 1 END,
               CASE WHEN NULLIF(quote_origin_cep,'') IS NOT NULL THEN 0 ELSE 1 END,
               created_at ASC
      LIMIT 1`,
    [cep]
  );
  return rows[0] || null;
}

async function listStores() {
  const db = requireDb();
  const { rows } = await db.query(
    `SELECT s.*,
      (SELECT COUNT(*) FROM app_users u WHERE u.store_id=s.id AND u.active=TRUE)::int AS active_users,
      (SELECT COUNT(*) FROM freight_orders f WHERE f.store_id=s.id)::int AS total_orders,
      COALESCE((SELECT SUM(f.customer_subtotal+f.payment_surcharge) FROM freight_orders f WHERE f.store_id=s.id),0) AS gross_sales
     FROM stores s ORDER BY s.created_at DESC`
  );
  return rows;
}

async function adminOverview() {
  const db = requireDb();
  const { rows } = await db.query(
    `SELECT
      (SELECT COUNT(*) FROM stores WHERE active=TRUE)::int AS active_stores,
      (SELECT COUNT(*) FROM app_users WHERE active=TRUE)::int AS active_users,
      (SELECT COUNT(*) FROM freight_orders)::int AS total_orders,
      (SELECT COUNT(*) FROM freight_orders WHERE status IN ('PAYMENT_PENDING','CASH_REMITTANCE_PENDING','CASH_REMITTANCE_PAYMENT_PENDING','SIMULATED_PAYMENT_PENDING'))::int AS pending_payments,
      (SELECT COUNT(*) FROM freight_orders WHERE status IN ('LABEL_AVAILABLE','LABEL_AVAILABLE_SIMULATED'))::int AS labels_available,
      COALESCE((SELECT SUM(customer_subtotal+payment_surcharge) FROM freight_orders),0) AS gross_sales,
      COALESCE((SELECT SUM(point_revenue_total) FROM freight_orders),0) AS point_revenue,
      COALESCE((SELECT SUM(postal_revenue_total) FROM freight_orders),0) AS postal_revenue`
  );
  return rows[0];
}

async function insertAudit(entry) {
  const db = requireDb();
  await db.query(
    `INSERT INTO audit_logs(id,user_id,store_id,user_email,action,entity_type,entity_id,metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
    [
      require("crypto").randomUUID(),
      entry.userId||null,entry.storeId||null,entry.userEmail||null,entry.action,
      entry.entityType||null,entry.entityId||null,JSON.stringify(entry.metadata||{})
    ]
  );
}

async function listAudit(limit=100) {
  const db = requireDb();
  const { rows } = await db.query(
    "SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT $1",
    [Math.max(1,Math.min(500,Number(limit)||100))]
  );
  return rows;
}

async function addOrderEvent(orderId,eventType,title,detail="",metadata={}) {
  const db = requireDb();
  const { rows } = await db.query(
    `INSERT INTO order_events(id,order_id,event_type,title,detail,metadata)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb) RETURNING *`,
    [require("crypto").randomUUID(),orderId,eventType,title,detail,JSON.stringify(metadata||{})]
  );
  return rows[0];
}

async function listCustodyScans(orderId,trackingCode){
  const {rows}=await requireDb().query(
    `SELECT id,tracking_code,stage,actor_store_id,proof,created_at FROM custody_scans
       WHERE order_id=$1 AND tracking_code=$2 ORDER BY created_at,id`,
    [orderId,trackingCode]
  );
  return rows;
}

async function recordCustodyScan({orderId,trackingCode,stage,actorUserId,actorStoreId,idempotencyKey,proofName,latitude,longitude,photo,destinationStoreId,isManager=false,deliveryEarning=0}){
  const crypto=require("node:crypto");
  const {validateScan,stages}=require("./custody");
  const connection=await requireDb().connect();
  try{
    await connection.query("BEGIN");
    const locked=await connection.query(
      `SELECT id,store_id,payment_status,is_simulation,package_data->>'carrierMode' AS carrier_mode FROM freight_orders WHERE id=$1
         AND (tracking_code=$2 OR EXISTS (
           SELECT 1 FROM jsonb_array_elements(COALESCE(shipment_volumes,'[]'::jsonb)) AS v
           WHERE COALESCE(v->>'trackingCode',v->>'tracking_code')=$2
         )) FOR UPDATE`,[orderId,trackingCode]);
    if(!locked.rows.length)throw Object.assign(new Error("Envio não encontrado."),{status:404});
    if(locked.rows[0].payment_status!=="PAID"||locked.rows[0].is_simulation){
      throw Object.assign(new Error("Somente envios reais e pagos podem ter movimentação de custódia."),{status:409});
    }
    const existing=await connection.query("SELECT * FROM custody_scans WHERE actor_user_id=$1 AND idempotency_key=$2",[actorUserId,idempotencyKey]);
    if(existing.rows.length){
      const previous=existing.rows[0];
      if(previous.order_id!==orderId||previous.tracking_code!==trackingCode||previous.stage!==stage||(stage==='TRANSFERRED'&&previous.proof?.destinationStoreId!==destinationStoreId)){
        throw Object.assign(new Error("Identificador de leitura reutilizado para outro evento."),{status:409});
      }
      await connection.query("COMMIT");
      return {scan:previous,replayed:true};
    }
    const previous=await connection.query(
      `SELECT stage,actor_store_id,proof FROM custody_scans WHERE order_id=$1 AND tracking_code=$2 ORDER BY created_at DESC,id DESC LIMIT 1`,
      [orderId,trackingCode]
    );
    const last=previous.rows[0]||null;
    // Cada leitura pertence à unidade que detém o pacote ou ao destino registrado na transferência.
    if(!isManager){
      if(!actorStoreId)throw Object.assign(new Error("Usuário sem unidade vinculada."),{status:403});
      const responsible=last
        ? (last.stage==='TRANSFERRED'?last.proof?.destinationStoreId:last.actor_store_id)
        : locked.rows[0].store_id;
      if(!responsible||String(responsible)!==String(actorStoreId))
        throw Object.assign(new Error("Este pacote está sob responsabilidade de outra unidade."),{status:403});
    }
    let destination=null;
    if(stage==='TRANSFERRED'){
      if(!/^[0-9a-f]{8}-[0-9a-f-]{27,36}$/i.test(String(destinationStoreId||'')))
        throw Object.assign(new Error("Selecione o ponto ou hub de destino."),{status:400});
      const {rows}=await connection.query('SELECT id,name,unit_type,active FROM stores WHERE id=$1',[destinationStoreId]);
      destination=rows[0]||null;
      if(!destination?.active || String(destination.id)===String(actorStoreId))
        throw Object.assign(new Error("Destino inativo ou igual à unidade atual."),{status:400});
    }else if(destinationStoreId){
      throw Object.assign(new Error("Destino só pode ser informado na transferência."),{status:400});
    }
    const validated=validateScan({code:trackingCode,stage,idempotencyKey,recipientName:proofName,latitude,longitude,photo},last?.stage||null);
    const scanId=crypto.randomUUID();
    const proof=stage==="DELIVERY_RECORDED"?{
      recipientName:validated.proofName,latitude:validated.latitude,longitude:validated.longitude,
      photo:validated.photo||null
    }:stage==='TRANSFERRED'?{destinationStoreId:destination.id,destinationName:destination.name}:{};
    const inserted=await connection.query(
      `INSERT INTO custody_scans(id,order_id,tracking_code,stage,actor_user_id,actor_store_id,idempotency_key,proof)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING *`,
      [scanId,orderId,trackingCode,stage,actorUserId,actorStoreId||null,idempotencyKey,JSON.stringify(proof)]
    );
    await connection.query(
      `INSERT INTO order_events(id,order_id,event_type,title,detail,metadata)
       VALUES($1,$2,'CUSTODY_SCAN',$3,$4,$5::jsonb)`,
      [crypto.randomUUID(),orderId,stages[stage].label,stage==='TRANSFERRED'?'Destino: '+destination.name:'Leitura interna da rede Postal',
       JSON.stringify({scanId,trackingCode,stage,destinationStoreId:destination?.id||null})]
    );
    if(stage==='DELIVERY_RECORDED'&&locked.rows[0].carrier_mode==='POSTAL_OWN'&&actorStoreId&&Number(deliveryEarning)>0){
      // Lançamento financeiro idempotente: não dispara split nem pagamento automático.
      await connection.query(
        `INSERT INTO point_earnings(id,store_id,client_user_id,earning_type,amount,status,reference_type,reference_id,metadata)
         VALUES($1,$2,NULL,'DELIVERY',$3,'EARNED','POSTAL_VOLUME',$4,$5::jsonb)
         ON CONFLICT(store_id,earning_type,reference_type,reference_id) DO NOTHING`,
        [crypto.randomUUID(),actorStoreId,Number(deliveryEarning),trackingCode,
         JSON.stringify({orderId,scanId,description:'Entrega final Postal Regional'})]
      );
    }
    await connection.query("COMMIT");
    return {scan:inserted.rows[0],replayed:false};
  }catch(error){await connection.query("ROLLBACK");throw error;}
  finally{connection.release();}
}

async function saveSimulatedShipment(id, trackingCode) {
  const db = requireDb();
  const { rows } = await db.query(
    `UPDATE freight_orders SET
       status='LABEL_AVAILABLE_SIMULATED',
       tracking_code=$2,
       is_simulation=TRUE,
       shipped_at=NOW(),
       updated_at=NOW()
     WHERE id=$1 RETURNING *`,
    [id,trackingCode]
  );
  return rows[0] || null;
}

async function listCreditPartners() {
  const db = requireDb();
  const { rows } = await db.query("SELECT * FROM credit_partners ORDER BY created_at DESC");
  return rows;
}

async function upsertCreditPartner(partner) {
  const db = requireDb();
  const id = partner.id || require("crypto").randomUUID();
  const { rows } = await db.query(
    `INSERT INTO credit_partners(id,code,name,integration_mode,api_base_url,active,metadata)
     VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)
     ON CONFLICT(code) DO UPDATE SET
       name=EXCLUDED.name,integration_mode=EXCLUDED.integration_mode,api_base_url=EXCLUDED.api_base_url,
       active=EXCLUDED.active,metadata=EXCLUDED.metadata,updated_at=NOW()
     RETURNING *`,
    [id,partner.code,partner.name,partner.integrationMode||"MANUAL",partner.apiBaseUrl||null,partner.active!==false,JSON.stringify(partner.metadata||{})]
  );
  return rows[0];
}

async function listCreditProducts(activeOnly=true) {
  const db = requireDb();
  const { rows } = await db.query(
    `SELECT p.*,cp.name AS partner_name,cp.code AS partner_code
     FROM credit_products p JOIN credit_partners cp ON cp.id=p.partner_id
     ${activeOnly ? "WHERE p.active=TRUE AND cp.active=TRUE" : ""}
     ORDER BY p.created_at DESC`
  );
  return rows;
}

async function upsertCreditProduct(product) {
  const db = requireDb();
  const id = product.id || require("crypto").randomUUID();
  const { rows } = await db.query(
    `INSERT INTO credit_products(
      id,partner_id,code,name,description,min_amount,max_amount,
      point_commission_percent,postal_commission_percent,active,metadata
    ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)
    ON CONFLICT(code) DO UPDATE SET
      partner_id=EXCLUDED.partner_id,name=EXCLUDED.name,description=EXCLUDED.description,
      min_amount=EXCLUDED.min_amount,max_amount=EXCLUDED.max_amount,
      point_commission_percent=EXCLUDED.point_commission_percent,
      postal_commission_percent=EXCLUDED.postal_commission_percent,
      active=EXCLUDED.active,metadata=EXCLUDED.metadata,updated_at=NOW()
    RETURNING *`,
    [id,product.partnerId,product.code,product.name,product.description||"",product.minAmount||null,product.maxAmount||null,
     product.pointCommissionPercent||0,product.postalCommissionPercent||0,product.active!==false,JSON.stringify(product.metadata||{})]
  );
  return rows[0];
}

async function createCreditProposal(proposal) {
  const db = requireDb();
  const id = proposal.id || require("crypto").randomUUID();
  const { rows } = await db.query(
    `INSERT INTO credit_proposals(
      id,store_id,user_id,product_id,applicant_name,applicant_document_hash,applicant_document_last4,
      applicant_phone,requested_amount,status,consent_at,metadata
    ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW(),$11::jsonb)
    RETURNING *`,
    [id,proposal.storeId||null,proposal.userId||null,proposal.productId,proposal.applicantName,
     proposal.documentHash||null,proposal.documentLast4||null,proposal.phone||null,proposal.requestedAmount,
     proposal.status||"LEAD",JSON.stringify(proposal.metadata||{})]
  );
  return rows[0];
}

async function listCreditProposals(scope={}) {
  const db = requireDb();
  const params=[];
  let where="";
  if(scope.storeId){params.push(scope.storeId);where="WHERE p.store_id=$1";}
  const { rows } = await db.query(
    `SELECT p.*,cp.name AS product_name,part.name AS partner_name
     FROM credit_proposals p
     JOIN credit_products cp ON cp.id=p.product_id
     JOIN credit_partners part ON part.id=cp.partner_id
     ${where}
     ORDER BY p.created_at DESC LIMIT 250`,
    params
  );
  return rows;
}

async function listInventoryMovements(partnerEmail, limit=100) {
  const db = requireDb();
  const { rows } = await db.query(
    `SELECT m.*,c.code,c.name,c.category
     FROM inventory_movements m
     JOIN catalog_items c ON c.id=m.item_id
     WHERE m.partner_email=$1
     ORDER BY m.created_at DESC
     LIMIT $2`,
    [partnerEmail,Math.max(1,Math.min(500,Number(limit)||100))]
  );
  return rows;
}

async function updateCreditProposalStatus(id, status, externalRef = null, metadata = {}) {
  const db = requireDb();
  const { rows } = await db.query(
    `UPDATE credit_proposals SET
       status=$2,
       external_ref=COALESCE($3,external_ref),
       metadata=metadata || $4::jsonb,
       updated_at=NOW()
     WHERE id=$1
     RETURNING *`,
    [id,status,externalRef,JSON.stringify(metadata||{})]
  );
  return rows[0] || null;
}

async function exportOperationalSnapshot() {
  const db = requireDb();
  const [
    stores,users,catalog,inventory,movements,orders,events,addons,
    creditPartners,creditProducts,creditProposals,audit,
    customerAccounts,walletTransactions,walletTopups,ecommerceConnections,ecommerceOrders,
    collectionRequests,pointEarnings
  ] = await Promise.all([
    db.query("SELECT * FROM stores ORDER BY created_at"),
    db.query("SELECT id,store_id,email,name,role,active,last_login_at,created_at,updated_at FROM app_users ORDER BY created_at"),
    db.query("SELECT * FROM catalog_items ORDER BY created_at"),
    db.query("SELECT * FROM partner_inventory ORDER BY partner_email,item_id"),
    db.query("SELECT * FROM inventory_movements ORDER BY created_at"),
    db.query("SELECT * FROM freight_orders ORDER BY created_at"),
    db.query("SELECT * FROM order_events ORDER BY created_at"),
    db.query("SELECT * FROM order_addons ORDER BY created_at"),
    db.query("SELECT * FROM credit_partners ORDER BY created_at"),
    db.query("SELECT * FROM credit_products ORDER BY created_at"),
    db.query("SELECT * FROM credit_proposals ORDER BY created_at"),
    db.query("SELECT * FROM audit_logs ORDER BY created_at"),
    db.query("SELECT * FROM customer_accounts ORDER BY created_at"),
    db.query("SELECT * FROM wallet_transactions ORDER BY created_at"),
    db.query("SELECT * FROM wallet_topups ORDER BY created_at"),
    db.query("SELECT * FROM ecommerce_connections ORDER BY created_at"),
    db.query("SELECT * FROM ecommerce_orders ORDER BY created_at"),
    db.query("SELECT * FROM collection_requests ORDER BY requested_at"),
    db.query("SELECT * FROM point_earnings ORDER BY created_at")
  ]);
  return {
    generatedAt:new Date().toISOString(),
    stores:stores.rows,users:users.rows,catalog:catalog.rows,inventory:inventory.rows,
    inventoryMovements:movements.rows,orders:orders.rows,orderEvents:events.rows,orderAddons:addons.rows,
    creditPartners:creditPartners.rows,creditProducts:creditProducts.rows,creditProposals:creditProposals.rows,
    customerAccounts:customerAccounts.rows,walletTransactions:walletTransactions.rows,walletTopups:walletTopups.rows,
    ecommerceConnections:ecommerceConnections.rows,ecommerceOrders:ecommerceOrders.rows,
    collectionRequests:collectionRequests.rows,pointEarnings:pointEarnings.rows,audit:audit.rows
  };
}

async function insertWebhookEvent({ id, provider, eventType, checkoutId, payload }) {
  const db = requireDb();
  const { rowCount } = await db.query(
    `INSERT INTO payment_webhook_events(id,provider,event_type,checkout_id,payload)
     VALUES ($1,$2,$3,$4,$5::jsonb)
     ON CONFLICT (id) DO NOTHING`,
    [id, provider, eventType, checkoutId || null, JSON.stringify(payload || {})]
  );
  return rowCount === 1;
}

async function getPendingWebhookEvents(provider, limit = 20) {
  const db = requireDb();
  const { rows } = await db.query(
    `SELECT * FROM payment_webhook_events
     WHERE provider=$1 AND processed_at IS NULL
     ORDER BY received_at ASC
     LIMIT $2`,
    [provider, Math.max(1, Math.min(100, Number(limit) || 20))]
  );
  return rows;
}

async function markWebhookProcessed(id, error = null) {
  const db = requireDb();
  await db.query(
    `UPDATE payment_webhook_events SET
       processed_at = CASE WHEN $2::text IS NULL THEN NOW() ELSE NULL END,
       processing_error = $2,
       received_at = received_at
     WHERE id=$1`,
    [id, error]
  );
}

async function listPostalTariffs(activeOnly = false) {
  const {rows}=await requireDb().query(
    `SELECT id,origin_city,destination_city,price,deadline_days,estimated_operating_cost,active,updated_at
       FROM postal_route_tariffs ${activeOnly?"WHERE active=TRUE":""}
       ORDER BY origin_city,destination_city`);
  return rows;
}

async function getPostalTariff(from,to) {
  const {rows}=await requireDb().query(
    `SELECT * FROM postal_route_tariffs WHERE origin_city=$1 AND destination_city=$2 AND active=TRUE LIMIT 1`,[from,to]);
  return rows[0]||null;
}

async function savePostalTariff({originCity,destinationCity,price,deadlineDays,estimatedOperatingCost,active,userId}) {
  const {rows}=await requireDb().query(
    `INSERT INTO postal_route_tariffs(id,origin_city,destination_city,price,deadline_days,estimated_operating_cost,active,updated_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT(origin_city,destination_city) DO UPDATE
       SET price=EXCLUDED.price,deadline_days=EXCLUDED.deadline_days,
           estimated_operating_cost=EXCLUDED.estimated_operating_cost,active=EXCLUDED.active,
           updated_by=EXCLUDED.updated_by,updated_at=NOW()
       RETURNING *`,[require("node:crypto").randomUUID(),originCity,destinationCity,price,deadlineDays,estimatedOperatingCost,active,userId]);
  return rows[0];
}

async function addPostalOperatingCost({orderId,description,amount,actorUserId,idempotencyKey}) {
  const {rows}=await requireDb().query(
    `INSERT INTO postal_operating_costs(id,order_id,description,amount,actor_user_id,idempotency_key)
       VALUES($1,$2,$3,$4,$5,$6)
       ON CONFLICT(actor_user_id,idempotency_key) DO UPDATE SET id=postal_operating_costs.id RETURNING *`,
    [require("node:crypto").randomUUID(),orderId,description,amount,actorUserId,idempotencyKey]);
  return rows[0];
}

module.exports = {
  pool,
  initDb,
  ensurePartner,
  getPartner,
  setPartnerWallet,
  insertOrder,
  listOrders,
  getOrder,
  getOrderByCheckoutId,
  findOrderByTrackingCode,
  findOrderByProviderReference,
  recordCustodyScan,
  listCustodyScans,
  setCheckout,
  markPaid,claimCheckout,
  updateStatus,
  updateOrderShippingParties,
  updateProviderPayment,
  listProviderPaymentRetryCandidates,
  listProviderConfirmationCandidates,
  providerPaymentSummary,
  saveProviderPendingShipment,
  saveShipment,
  listCatalogItems,
  getCatalogItemByCode,
  upsertCatalogItem,
  getPartnerCatalog,
  setInventory,
  receiveInventory,
  insertOrderAddons,
  getOrderAddons,
  consumeOrderInventory,
  releaseOrderInventory,
  listInventoryMovements,
  findUserByEmail,
  getUserById,
  createUser,
  updateUser,
  listUsers,
  deleteUser,
  listStoreUsers,
  touchUserLogin,
  listWhiteLabelCarriers,
  getWhiteLabelCarrier,
  createWhiteLabelCarrier,
  updateWhiteLabelCarrier,
  createStore,
  updateStore,
  getStore,
  findStoreForQuoteOrigin,
  listStores,
  adminOverview,
  insertAudit,
  listAudit,
  addOrderEvent,
  saveSimulatedShipment,
  listOrdersScoped,
  listCreditPartners,
  upsertCreditPartner,
  listCreditProducts,
  upsertCreditProduct,
  createCreditProposal,
  listCreditProposals,
  updateCreditProposalStatus,
  exportOperationalSnapshot,
  insertWebhookEvent,
  getPendingWebhookEvents,
  markWebhookProcessed
  ,listPostalTariffs,getPostalTariff,savePostalTariff,addPostalOperatingCost
};
