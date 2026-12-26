
async function ensureOrdersTable(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      whatsapp TEXT NOT NULL,
      items_json TEXT NOT NULL,
      total_xaf INTEGER DEFAULT 0,
      status TEXT DEFAULT 'pending',
      payment_status TEXT DEFAULT 'pending',
      activation_status TEXT DEFAULT 'pending',
      is_test INTEGER NOT NULL DEFAULT 0,
      is_renewal INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();

  try {
    await env.DB.prepare(
      "ALTER TABLE orders ADD COLUMN payment_status TEXT DEFAULT 'pending'"
    ).run();
  } catch {}

  try {
    await env.DB.prepare(
      "ALTER TABLE orders ADD COLUMN activation_status TEXT DEFAULT 'pending'"
    ).run();
  } catch {}
  try { await env.DB.prepare("ALTER TABLE orders ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0").run(); } catch {}
  try { await env.DB.prepare("ALTER TABLE orders ADD COLUMN is_renewal INTEGER NOT NULL DEFAULT 0").run(); } catch {}

  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS order_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL,
      action TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();

  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      service_id TEXT NOT NULL,
      service_name TEXT NOT NULL,
      duration TEXT NOT NULL,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      whatsapp TEXT NOT NULL,
      activation_date TEXT NOT NULL,
      expiration_date TEXT NOT NULL,
      price_xaf INTEGER DEFAULT 0,
      status TEXT DEFAULT 'active',
      reminder_sent_at TEXT,
      stock_profile_id TEXT,
      stock_profile_label TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
  try { await env.DB.prepare("ALTER TABLE subscriptions ADD COLUMN stock_profile_id TEXT").run(); } catch {}
  try { await env.DB.prepare("ALTER TABLE subscriptions ADD COLUMN stock_profile_label TEXT").run(); } catch {}

  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_subscriptions_order
    ON subscriptions(order_id)
  `).run();

  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_subscriptions_expiration
    ON subscriptions(expiration_date)
  `).run();

  await ensureCustomerPaymentTables(env);
}



async function ensureCustomerPaymentTables(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      whatsapp TEXT NOT NULL UNIQUE,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      customer_id TEXT,
      amount_xaf INTEGER NOT NULL DEFAULT 0,
      method TEXT NOT NULL DEFAULT 'Validation manuelle',
      reference TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'confirmed',
      paid_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_payments_customer ON payments(customer_id)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_payments_paid_at ON payments(paid_at DESC)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(last_name, first_name)").run();
  try { await env.DB.prepare("ALTER TABLE orders ADD COLUMN customer_id TEXT").run(); } catch {}
  await env.DB.prepare(`
    INSERT OR IGNORE INTO customers (id, first_name, last_name, whatsapp)
    SELECT 'legacy-customer-' || MIN(id), MIN(first_name), MIN(last_name), whatsapp
    FROM orders WHERE whatsapp IS NOT NULL AND TRIM(whatsapp) <> ''
    GROUP BY whatsapp
  `).run();
  await env.DB.prepare(`
    UPDATE orders SET customer_id = (
      SELECT customers.id FROM customers WHERE customers.whatsapp = orders.whatsapp LIMIT 1
    ) WHERE customer_id IS NULL
  `).run();
  await env.DB.prepare(`
    INSERT OR IGNORE INTO payments
      (id, order_id, customer_id, amount_xaf, method, status, paid_at)
    SELECT 'legacy-payment-' || orders.id, orders.id, orders.customer_id,
      COALESCE(orders.total_xaf, 0), 'Validation historique', 'confirmed',
      COALESCE((
        SELECT order_history.created_at FROM order_history
        WHERE order_history.order_id = orders.id AND order_history.action = 'Paiement confirmé'
        ORDER BY order_history.created_at ASC LIMIT 1
      ), orders.created_at)
    FROM orders WHERE orders.payment_status = 'confirmed'
  `).run();
}


async function ensureStockTables(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS stock_accounts (id TEXT PRIMARY KEY,service_id TEXT NOT NULL,account_label TEXT NOT NULL,login TEXT NOT NULL,password TEXT NOT NULL,notes TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP)`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS stock_profiles (id TEXT PRIMARY KEY,account_id TEXT NOT NULL,profile_label TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'available',customer_name TEXT DEFAULT '',customer_whatsapp TEXT DEFAULT '',rental_start TEXT,rental_end TEXT,assigned_at TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(account_id) REFERENCES stock_accounts(id))`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS stock_rental_history (id TEXT PRIMARY KEY,profile_id TEXT NOT NULL,customer_name TEXT NOT NULL,customer_whatsapp TEXT NOT NULL,rental_start TEXT NOT NULL,rental_end TEXT NOT NULL,assigned_at TEXT,released_at TEXT DEFAULT CURRENT_TIMESTAMP)`).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_stock_profiles_account ON stock_profiles(account_id)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_stock_profiles_status_end ON stock_profiles(status,rental_end)").run();
}

async function releaseExpiredStockProfiles(env) {
  await ensureStockTables(env);
  const today=new Date().toLocaleDateString("en-CA",{timeZone:"Africa/Brazzaville"});
  const expired=await env.DB.prepare("SELECT id,customer_name,customer_whatsapp,rental_start,rental_end,assigned_at FROM stock_profiles WHERE status='rented' AND rental_end < ?").bind(today).all();
  if(!(expired.results||[]).length)return;
  const statements=[];
  for(const p of expired.results){
    statements.push(env.DB.prepare("INSERT INTO stock_rental_history (id,profile_id,customer_name,customer_whatsapp,rental_start,rental_end,assigned_at,released_at) VALUES (?,?,?,?,?,?,?,CURRENT_TIMESTAMP)").bind(crypto.randomUUID(),p.id,p.customer_name,p.customer_whatsapp,p.rental_start,p.rental_end,p.assigned_at));
    statements.push(env.DB.prepare("UPDATE stock_profiles SET status='available',customer_name='',customer_whatsapp='',rental_start=NULL,rental_end=NULL,assigned_at=NULL WHERE id=? AND status='rented' AND rental_end < ?").bind(p.id,today));
  }
  await env.DB.batch(statements);
}

async function ensureFinanceTable(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS finance_entries (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK(type IN ('supplier', 'expense')),
      category TEXT NOT NULL,
      vendor TEXT DEFAULT '',
      description TEXT NOT NULL,
      amount_xaf INTEGER NOT NULL,
      entry_date TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_finance_entries_date
    ON finance_entries(entry_date DESC)
  `).run();
}

async function ensureSettingsTable(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS app_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("INSERT OR IGNORE INTO app_settings (setting_key, setting_value) VALUES ('whatsapp_business', '242067224345')").run();
}
async function ensurePricesTable(env) {
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS subscription_prices (service_id TEXT NOT NULL, duration TEXT NOT NULL, price_xaf INTEGER NOT NULL DEFAULT 0, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(service_id,duration))').run();
  const services=['netflix','disney','youtube','spotify','apple','canva','prime']; const durations=['1 mois','3 mois','12 mois']; const statements=[];
  for (const serviceId of services) for (const duration of durations) statements.push(env.DB.prepare('INSERT OR IGNORE INTO subscription_prices (service_id,duration,price_xaf) VALUES (?, ?, 0)').bind(serviceId,duration));
  if (statements.length) await env.DB.batch(statements);
}
async function ensureServiceVisibilityTable(env) {
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS service_visibility (service_id TEXT PRIMARY KEY, is_enabled INTEGER NOT NULL DEFAULT 1, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)').run();
  const services=['netflix','disney','youtube','spotify','apple','canva','prime'];
  await env.DB.batch(services.map(id=>env.DB.prepare('INSERT OR IGNORE INTO service_visibility (service_id,is_enabled) VALUES (?,1)').bind(id)));
}
async function ensureOffersTable(env) {
  await ensurePricesTable(env);
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS offers (id TEXT PRIMARY KEY, service_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT "", active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)').run();
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS offer_prices (offer_id TEXT NOT NULL, duration TEXT NOT NULL, price_xaf INTEGER NOT NULL DEFAULT 0, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(offer_id,duration))').run();
  const services=['netflix','disney','youtube','spotify','apple','canva','prime']; const durations=['1 mois','3 mois','12 mois']; const statements=[];
  for (const serviceId of services) {
    const offerId=serviceId+'-standard';
    statements.push(env.DB.prepare("INSERT OR IGNORE INTO offers (id,service_id,name,description,active,sort_order) VALUES (?,?,'Standard','Formule standard',1,0)").bind(offerId,serviceId));
    for (const duration of durations) statements.push(env.DB.prepare("INSERT OR IGNORE INTO offer_prices (offer_id,duration,price_xaf) SELECT ?, ?, price_xaf FROM subscription_prices WHERE service_id=? AND duration=?").bind(offerId,duration,serviceId,duration));
  }
  await env.DB.batch(statements);
}

function json(data, status = 200, extraHeaders = {}) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      ...extraHeaders
    }
  });
}

function base64urlEncode(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);

  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function base64urlDecode(value) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - value.length % 4) % 4);
  const binary = atob(padded);

  return Uint8Array.from(binary, c => c.charCodeAt(0));
}

async function getSigningKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

async function createSession(secret, claims = {}) {
  const payload = {
    sub: "admin",
    ...claims,
    exp: Math.floor(Date.now() / 1000) + 86400,
    nonce: crypto.randomUUID()
  };

  const encodedPayload = base64urlEncode(
    new TextEncoder().encode(JSON.stringify(payload))
  );

  const key = await getSigningKey(secret);

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(encodedPayload)
  );

  return encodedPayload + "." +
    base64urlEncode(new Uint8Array(signature));
}

async function verifySession(request, secret) {
  try {
    if (!secret) return false;

    const cookie = request.headers.get("Cookie") || "";
    const match = cookie.match(/(?:^|;\s*)stream242_admin=([^;]+)/);

    if (!match) return false;

    const parts = match[1].split(".");
    if (parts.length !== 2) return false;

    const key = await getSigningKey(secret);

    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      base64urlDecode(parts[1]),
      new TextEncoder().encode(parts[0])
    );

    if (!valid) return false;

    const payload = JSON.parse(
      new TextDecoder().decode(base64urlDecode(parts[0]))
    );

    return payload.sub === "admin" &&
      Number(payload.exp) > Math.floor(Date.now() / 1000);

  } catch {
    return false;
  }
}

async function sameSecret(a, b) {
  const encoder = new TextEncoder();

  const hashA = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(a))
  );

  const hashB = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(b))
  );

  let difference = 0;

  for (let i = 0; i < hashA.length; i++) {
    difference |= hashA[i] ^ hashB[i];
  }

  return difference === 0;
}

async function ensureAdminUsersTable(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS admin_users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    permissions_json TEXT NOT NULL DEFAULT '[]',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`).run();
}

const ADMIN_PERMISSION_KEYS = ["orders","subscriptions","stock","customers","payments","finance","offers","settings","analytics"];

async function hashAdminPassword(password, salt) {
  const key = await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({name:"PBKDF2",salt:new TextEncoder().encode(salt),iterations:100000,hash:"SHA-256"},key,256);
  return base64urlEncode(new Uint8Array(bits));
}

async function getSessionPayload(request, secret) {
  try {
    if (!secret) return null;
    const cookie = request.headers.get("Cookie") || "";
    const match = cookie.match(/(?:^|;\s*)stream242_admin=([^;]+)/);
    if (!match) return null;
    const parts = match[1].split(".");
    if (parts.length !== 2) return null;
    const key = await getSigningKey(secret);
    const valid = await crypto.subtle.verify("HMAC",key,base64urlDecode(parts[1]),new TextEncoder().encode(parts[0]));
    if (!valid) return null;
    const payload = JSON.parse(new TextDecoder().decode(base64urlDecode(parts[0])));
    if (payload.sub !== "admin" || Number(payload.exp) <= Math.floor(Date.now()/1000)) return null;
    if (payload.role === "owner" && payload.username) return payload;
    if (payload.role === "staff" && payload.adminId && payload.username) return payload;
    return null;
  } catch { return null; }
}

async function requireAdmin(request, env) {
  const payload = await getSessionPayload(request, env.ADMIN_SESSION_SECRET || "");
  if (!payload) return false;
  if (payload.role === "owner") return true;
  try {
    await ensureAdminUsersTable(env);
    const user = await env.DB.prepare("SELECT active, permissions_json FROM admin_users WHERE id=?").bind(payload.adminId).first();
    if (!user || Number(user.active) !== 1) return false;
    let permissions=[]; try { permissions=JSON.parse(user.permissions_json||"[]"); } catch {}
    const path = new URL(request.url).pathname;
    const permission = path.includes("/orders") ? "orders" : path.includes("/subscriptions") ? "subscriptions" : path.includes("/stock") ? "stock" : path.includes("/customers") ? "customers" : path.includes("/payments") ? "payments" : path.includes("/finance") ? "finance" : (path.includes("/offers") || path.includes("/prices") || path.includes("/service-visibility")) ? "offers" : path.includes("/settings") ? "settings" : path.includes("/analytics") ? "analytics" : "";
    return Boolean(permission && permissions.includes(permission));
  } catch { return false; }
}


async function ensureClientAuthTables(env) {
  try { await env.DB.prepare("ALTER TABLE customers ADD COLUMN gender TEXT").run(); } catch {}
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS client_auth (
    customer_id TEXT PRIMARY KEY, pin_hash TEXT NOT NULL, pin_salt TEXT NOT NULL,
    failed_attempts INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0,
    session_version INTEGER NOT NULL DEFAULT 1, is_test INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`).run();
  try { await env.DB.prepare("ALTER TABLE client_auth ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0").run(); } catch {}
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS client_registration_approvals (
    customer_id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS client_registration_events (
    customer_id TEXT PRIMARY KEY, registered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    is_test INTEGER NOT NULL DEFAULT 0
  )`).run();
  try { await env.DB.prepare("ALTER TABLE client_registration_events ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0").run(); } catch {}
}
async function ensureAnalyticsTables(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS site_visits (
    id TEXT PRIMARY KEY, visitor_id TEXT NOT NULL, page_path TEXT NOT NULL,
    visited_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_site_visits_date ON site_visits(visited_at)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_site_visits_visitor ON site_visits(visitor_id,visited_at)").run();
}
async function hashClientPin(pin,salt) {
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(pin),"PBKDF2",false,["deriveBits"]);
  const bits=await crypto.subtle.deriveBits({name:"PBKDF2",salt:new TextEncoder().encode(salt),iterations:100000,hash:"SHA-256"},key,256);
  return base64urlEncode(new Uint8Array(bits));
}
async function createClientSession(secret,customerId,sessionVersion) {
  const encoded=base64urlEncode(new TextEncoder().encode(JSON.stringify({sub:"client",customerId,sessionVersion,exp:Math.floor(Date.now()/1000)+2592000,nonce:crypto.randomUUID()})));
  const key=await getSigningKey(secret),signature=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(encoded));
  return encoded+"."+base64urlEncode(new Uint8Array(signature));
}
async function getClientSession(request,env) {
  try {
    const secret=env.ADMIN_SESSION_SECRET||"",cookie=request.headers.get("Cookie")||"",match=cookie.match(/(?:^|;\s*)stream242_client=([^;]+)/);
    if(!secret||!match)return null;
    const parts=match[1].split(".");if(parts.length!==2)return null;
    const key=await getSigningKey(secret),valid=await crypto.subtle.verify("HMAC",key,base64urlDecode(parts[1]),new TextEncoder().encode(parts[0]));
    if(!valid)return null;
    const payload=JSON.parse(new TextDecoder().decode(base64urlDecode(parts[0])));
    if(payload.sub!=="client"||!payload.customerId||Number(payload.exp)<=Math.floor(Date.now()/1000))return null;
    await ensureClientAuthTables(env);
    const row=await env.DB.prepare(`SELECT c.id,c.first_name,c.last_name,c.whatsapp,c.gender,a.session_version,a.is_test FROM customers c JOIN client_auth a ON a.customer_id=c.id WHERE c.id=?`).bind(payload.customerId).first();
    if(!row||Number(row.session_version)!==Number(payload.sessionVersion))return null;
    return {id:row.id,firstName:row.first_name,lastName:row.last_name,whatsapp:row.whatsapp,gender:row.gender||"",sessionVersion:Number(row.session_version),isTest:Number(row.is_test||0)===1};
  } catch{return null;}
}
function clientSessionCookie(token){return `stream242_client=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`;}
function clientPublicData(client){return {id:client.id,firstName:client.firstName,lastName:client.lastName,whatsapp:client.whatsapp,gender:client.gender||""};}

// Conversion des durées en nombre de mois
function getDurationMonths(duration) {
  const match = String(duration || "").match(/^(\d+)\s*mois$/i);
  if (!match) return 0;

  const months = Number(match[1]);

  return [1, 3, 12].includes(months) ? months : 0;
}

// Ajout de mois en conservant correctement le jour du mois
function addMonths(dateValue, months) {
  const date = new Date(
    String(dateValue).replace(" ", "T") + "Z"
  );

  if (Number.isNaN(date.getTime())) {
    throw new Error("Date d'activation invalide.");
  }

  const day = date.getUTCDate();

  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);

  const lastDay = new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      0
    )
  ).getUTCDate();

  date.setUTCDate(Math.min(day, lastDay));

  return date.toISOString().slice(0, 19).replace("T", " ");
}

function currentSqlDate() {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

// Préparation d'une fiche d'abonnement
function makeSubscription(order, item, activationDate, id) {
  const months = getDurationMonths(item.duration);

  if (!months) {
    throw new Error("Durée d'abonnement non reconnue.");
  }

  return {
    id,
    orderId: order.id,
    serviceId: String(item.id || item.name || "service"),
    serviceName: String(item.name || item.id || "Service"),
    duration: String(item.duration),
    firstName: order.first_name,
    lastName: order.last_name,
    whatsapp: order.whatsapp,
    activationDate,
    expirationDate: addMonths(activationDate, months),
    price: Number(item.price || 0)
  };
}

// Création des fiches en base de données
function subscriptionInsert(env, subscription, ignoreDuplicate = false) {
  return env.DB.prepare(`
    INSERT ${ignoreDuplicate ? "OR IGNORE" : ""} INTO subscriptions (
      id,
      order_id,
      service_id,
      service_name,
      duration,
      first_name,
      last_name,
      whatsapp,
      activation_date,
      expiration_date,
      price_xaf,
      status,
      stock_profile_id,
      stock_profile_label
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
  `).bind(
    subscription.id,
    subscription.orderId,
    subscription.serviceId,
    subscription.serviceName,
    subscription.duration,
    subscription.firstName,
    subscription.lastName,
    subscription.whatsapp,
    subscription.activationDate,
    subscription.expirationDate,
    Number(subscription.price || 0),
    subscription.stockProfileId||null,
    subscription.stockProfileLabel||null
  );
}

// Récupération des anciennes commandes déjà activées
// pour créer leurs fiches sans modifier leur date d'activation.
async function migrateActivatedOrders(env) {
  const result = await env.DB.prepare(`
    SELECT
      id,
      first_name,
      last_name,
      whatsapp,
      items_json
    FROM orders
    WHERE activation_status = 'activated'
  `).all();

  for (const order of result.results || []) {
    const existing = await env.DB.prepare(`
      SELECT COUNT(*) AS total
      FROM subscriptions
      WHERE order_id = ?
    `).bind(order.id).first();

    if (Number(existing?.total || 0) > 0) continue;

    const history = await env.DB.prepare(`
      SELECT created_at
      FROM order_history
      WHERE order_id = ?
        AND (action LIKE 'Abonnement activé%' OR action = 'Tous les abonnements activés')
      ORDER BY created_at ASC
      LIMIT 1
    `).bind(order.id).first();

    // On ne crée pas de fausse date si l'activation
    // historique n'est pas disponible.
    if (!history?.created_at) continue;

    let items = [];

    try {
      items = JSON.parse(order.items_json || "[]");
    } catch {
      continue;
    }

    if (!Array.isArray(items) || !items.length) continue;

    const statements = [];

    for (let index = 0; index < items.length; index++) {
      const item = items[index];

      try {
        const subscription = makeSubscription(
          order,
          item,
          history.created_at,
          `legacy-${order.id}-${index}`
        );

        statements.push(
          subscriptionInsert(env, subscription, true)
        );
      } catch {
        // Une durée inconnue est ignorée sans bloquer les autres.
      }
    }

    if (statements.length) {
      await env.DB.batch(statements);
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Diagnostic
    if (
      url.pathname === "/api/admin/diagnostic" &&
      request.method === "GET"
    ) {
      return json({
        diagnostic: true,
        ADMIN_USERNAME: Boolean(env.ADMIN_USERNAME),
        ADMIN_PASSWORD: Boolean(env.ADMIN_PASSWORD),
        ADMIN_SESSION_SECRET: Boolean(env.ADMIN_SESSION_SECRET)
      });
    }

    if (url.pathname === "/api/public-settings" && request.method === "GET") {
      try { await ensureSettingsTable(env); const row = await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='whatsapp_business'").first(); return json({ success:true, whatsappBusiness:row?.setting_value||"242067224345" }); }
      catch { return json({ error:"Paramètres indisponibles." },500); }
    }
    // Catalogue réservé aux clients connectés : aucune formule ni aucun tarif avant authentification
    if (url.pathname === "/api/offers" && request.method === "GET") {
      if (!(await getClientSession(request,env))) return json({error:"Inscrivez-vous ou connectez-vous pour consulter le catalogue."},401);
      try {
        await ensureOffersTable(env);
        await ensureServiceVisibilityTable(env);
        const result=await env.DB.prepare("SELECT o.id,o.service_id,o.name,o.description,p.duration,p.price_xaf FROM offers o JOIN service_visibility v ON v.service_id=o.service_id AND v.is_enabled=1 JOIN offer_prices p ON p.offer_id=o.id AND p.price_xaf>0 WHERE o.active=1 ORDER BY o.service_id,o.sort_order,o.created_at,p.duration").all();
        const map=new Map();
        for(const r of result.results||[]){if(!map.has(r.id))map.set(r.id,{id:r.id,serviceId:r.service_id,name:r.name,description:r.description,prices:{}});if(r.duration)map.get(r.id).prices[r.duration]=Number(r.price_xaf||0);}
        return json({success:true,offers:Array.from(map.values())});
      } catch { return json({error:"Impossible de charger les formules."},500); }
    }
    // Tarifs historiques également protégés pour éviter tout accès public au catalogue
    if (url.pathname === "/api/prices" && request.method === "GET") {
      if (!(await getClientSession(request,env))) return json({error:"Inscrivez-vous ou connectez-vous pour consulter le catalogue."},401);
      try { await ensurePricesTable(env); const result=await env.DB.prepare("SELECT service_id,duration,price_xaf FROM subscription_prices ORDER BY service_id,duration").all(); return json({success:true,prices:(result.results||[]).map(row=>({serviceId:row.service_id,duration:row.duration,price:Number(row.price_xaf||0)}))}); }
      catch { return json({error:"Impossible de récupérer les tarifs."},500); }
    }


    if (url.pathname === "/api/analytics/visit" && request.method === "POST") {
      try{
        const body=await request.json(),visitorId=String(body.visitorId||""),pagePath=String(body.path||"/").split("?")[0];
        if(!/^[a-zA-Z0-9_-]{12,80}$/.test(visitorId))return json({error:"Identifiant de visite invalide."},400);
        await ensureAnalyticsTables(env);
        const recent=await env.DB.prepare("SELECT id FROM site_visits WHERE visitor_id=? AND visited_at>=datetime('now','-30 minutes') LIMIT 1").bind(visitorId).first();
        if(recent)return json({success:true,recorded:false});
        await env.DB.prepare("INSERT INTO site_visits (id,visitor_id,page_path) VALUES (?,?,?)").bind(crypto.randomUUID(),visitorId,pagePath==="/client.html"?"/client.html":"/").run();
        return json({success:true,recorded:true});
      }catch{return json({error:"Statistiques momentanément indisponibles."},500);}
    }

    if (url.pathname === "/api/client/register" && request.method === "POST") {
      if (!env.ADMIN_SESSION_SECRET) return json({error:"L’inscription est momentanément indisponible. Réessayez plus tard."},503);
      try {
        const body=await request.json(),firstName=String(body.firstName||"").trim().toUpperCase(),lastName=String(body.lastName||"").trim().toUpperCase(),whatsapp=String(body.whatsapp||"").replace(/[^0-9]/g,""),pin=String(body.pin||""),gender=String(body.gender||"");
        if(!firstName||!lastName||!["madame","monsieur"].includes(gender)||whatsapp.length<8||whatsapp.length>15||!/^\d{6}$/.test(pin))return json({error:"Renseignez votre civilité, vos nom et prénom, votre numéro WhatsApp et un PIN de 6 chiffres."},400);
        await ensureOrdersTable(env);await ensureClientAuthTables(env);
        const existing=await env.DB.prepare("SELECT id,first_name,last_name,gender FROM customers WHERE whatsapp=?").bind(whatsapp).first();
        const customerId=existing?.id||crypto.randomUUID(),salt=base64urlEncode(crypto.getRandomValues(new Uint8Array(16))),pinHash=await hashClientPin(pin,salt);
        if(existing){
          const approval=await env.DB.prepare("SELECT customer_id FROM client_registration_approvals WHERE customer_id=? AND expires_at>?").bind(customerId,Date.now()).first();
          if(!approval)return json({error:"Ce numéro est déjà associé à un dossier client. Contactez STREAM242 pour vérifier votre identité et autoriser l'accès à votre historique."},409);
          await env.DB.batch([env.DB.prepare("INSERT INTO client_auth (customer_id,pin_hash,pin_salt) VALUES (?,?,?)").bind(customerId,pinHash,salt),env.DB.prepare("UPDATE customers SET gender=COALESCE(NULLIF(gender,''),?) WHERE id=?").bind(gender,customerId),env.DB.prepare("DELETE FROM client_registration_approvals WHERE customer_id=?").bind(customerId)]);
        }else{
          await env.DB.batch([env.DB.prepare("INSERT INTO customers (id,first_name,last_name,whatsapp,gender) VALUES (?,?,?,?,?)").bind(customerId,firstName,lastName,whatsapp,gender),env.DB.prepare("INSERT INTO client_auth (customer_id,pin_hash,pin_salt) VALUES (?,?,?)").bind(customerId,pinHash,salt)]);
        }
        await env.DB.prepare("INSERT OR IGNORE INTO client_registration_events (customer_id,registered_at) SELECT customer_id,created_at FROM client_auth WHERE customer_id=?").bind(customerId).run();
        const token=await createClientSession(env.ADMIN_SESSION_SECRET||"",customerId,1),client={id:customerId,firstName:existing?.first_name||firstName,lastName:existing?.last_name||lastName,whatsapp,gender:existing?.gender||gender};
        return json({success:true,client:clientPublicData(client),message:"Compte créé. Conservez votre PIN à 6 chiffres et ne le partagez avec personne."},201,{"Set-Cookie":clientSessionCookie(token)});
      } catch(error){ console.error("CLIENT_REGISTER_ERROR", error?.stack || error?.message || String(error)); return json({error:"Impossible de créer le compte. Vérifiez le numéro WhatsApp ou contactez l'assistance."},500);}
    }

    if (url.pathname === "/api/client/login" && request.method === "POST") {
      if (!env.ADMIN_SESSION_SECRET) return json({error:"La connexion est momentanément indisponible. Réessayez plus tard."},503);
      try {
        const body=await request.json(),whatsapp=String(body.whatsapp||"").replace(/[^0-9]/g,""),pin=String(body.pin||"");
        if(whatsapp.length<8||whatsapp.length>15||!/^\d{6}$/.test(pin))return json({error:"Numéro WhatsApp ou PIN invalide."},400);
        await ensureClientAuthTables(env);
        const row=await env.DB.prepare(`SELECT c.id,c.first_name,c.last_name,c.whatsapp,c.gender,a.pin_hash,a.pin_salt,a.failed_attempts,a.locked_until,a.session_version FROM customers c JOIN client_auth a ON a.customer_id=c.id WHERE c.whatsapp=?`).bind(whatsapp).first();
        if(!row)return json({error:"Numéro WhatsApp ou PIN incorrect."},401);
        if(Number(row.locked_until||0)>Date.now())return json({error:"Trop de tentatives. Réessayez dans quelques minutes."},429);
        const valid=await sameSecret(await hashClientPin(pin,row.pin_salt),row.pin_hash);
        if(!valid){
          const attempts=Number(row.failed_attempts||0)+1,lockedUntil=attempts>=5?Date.now()+15*60*1000:0;
          await env.DB.prepare("UPDATE client_auth SET failed_attempts=?,locked_until=?,updated_at=CURRENT_TIMESTAMP WHERE customer_id=?").bind(lockedUntil?0:attempts,lockedUntil,row.id).run();
          return json({error:lockedUntil?"Trop de tentatives. Votre accès est temporairement bloqué.":"Numéro WhatsApp ou PIN incorrect."},lockedUntil?429:401);
        }
        await env.DB.prepare("UPDATE client_auth SET failed_attempts=0,locked_until=0,updated_at=CURRENT_TIMESTAMP WHERE customer_id=?").bind(row.id).run();
        const client={id:row.id,firstName:row.first_name,lastName:row.last_name,whatsapp:row.whatsapp,gender:row.gender||""},token=await createClientSession(env.ADMIN_SESSION_SECRET||"",row.id,Number(row.session_version||1));
        return json({success:true,client:clientPublicData(client)},200,{"Set-Cookie":clientSessionCookie(token)});
      } catch{return json({error:"Impossible de se connecter pour le moment."},500);}
    }

    if (url.pathname === "/api/client/session" && request.method === "GET") {
      const client=await getClientSession(request,env);
      return client?json({success:true,client:clientPublicData(client)}):json({success:false},401);
    }
    if (url.pathname === "/api/client/logout" && request.method === "POST") {
      return json({success:true},200,{"Set-Cookie":"stream242_client=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0"});
    }
    if (url.pathname === "/api/client/profile" && request.method === "PUT") {
      const client=await getClientSession(request,env);if(!client)return json({error:"Connectez-vous pour continuer."},401);
      return json({error:"Le prénom et le nom sont enregistrés dans votre dossier client et ne peuvent pas être modifiés depuis cet espace. Contactez l’assistance STREAM242 en cas d’erreur."},403);
    }
    if (url.pathname === "/api/client/change-pin" && request.method === "POST") {
      const client=await getClientSession(request,env);if(!client)return json({error:"Connectez-vous pour continuer."},401);
      try{
        const body=await request.json(),oldPin=String(body.oldPin||""),newPin=String(body.newPin||"");
        if(!/^\d{6}$/.test(oldPin)||!/^\d{6}$/.test(newPin))return json({error:"Les PIN doivent contenir exactement 6 chiffres."},400);
        const row=await env.DB.prepare("SELECT pin_hash,pin_salt,session_version,failed_attempts,locked_until FROM client_auth WHERE customer_id=?").bind(client.id).first();
        if(!row)return json({error:"Compte client introuvable."},404);
        if(Number(row.locked_until||0)>Date.now())return json({error:"Trop de tentatives. Réessayez dans quelques minutes."},429);
        if(!await sameSecret(await hashClientPin(oldPin,row.pin_salt),row.pin_hash)){
          const attempts=Number(row.failed_attempts||0)+1,lockedUntil=attempts>=5?Date.now()+15*60*1000:0;
          await env.DB.prepare("UPDATE client_auth SET failed_attempts=?,locked_until=?,updated_at=CURRENT_TIMESTAMP WHERE customer_id=?").bind(lockedUntil?0:attempts,lockedUntil,client.id).run();
          return json({error:lockedUntil?"Trop de tentatives. Votre accès est temporairement bloqué.":"L'ancien PIN est incorrect."},lockedUntil?429:401);
        }
        const salt=base64urlEncode(crypto.getRandomValues(new Uint8Array(16))),hash=await hashClientPin(newPin,salt),version=Number(row.session_version||1)+1;
        await env.DB.prepare("UPDATE client_auth SET pin_hash=?,pin_salt=?,session_version=?,failed_attempts=0,locked_until=0,updated_at=CURRENT_TIMESTAMP WHERE customer_id=?").bind(hash,salt,version,client.id).run();
        const token=await createClientSession(env.ADMIN_SESSION_SECRET||"",client.id,version);
        return json({success:true,message:"Votre PIN a été modifié."},200,{"Set-Cookie":clientSessionCookie(token)});
      }catch{return json({error:"Impossible de modifier le PIN."},500);}
    }
    if (url.pathname === "/api/client/renew" && request.method === "POST") {
      const client=await getClientSession(request,env);
      if(!client)return json({error:"Connectez-vous pour renouveler un abonnement."},401);
      try{
        const body=await request.json(),subscriptionId=String(body.subscriptionId||"");
        if(!subscriptionId)return json({error:"Abonnement invalide."},400);
        await ensureOrdersTable(env);await ensureOffersTable(env);await ensureServiceVisibilityTable(env);
        const subscription=await env.DB.prepare(`SELECT s.id,s.order_id,s.service_id,s.service_name,s.duration,o.items_json
          FROM subscriptions s JOIN orders o ON o.id=s.order_id
          WHERE s.id=? AND o.customer_id=?`).bind(subscriptionId,client.id).first();
        if(!subscription)return json({error:"Cet abonnement ne vous appartient pas ou n'existe plus."},404);
        let oldItems=[];try{oldItems=JSON.parse(subscription.items_json||"[]");}catch{}
        const original=oldItems.find(item=>String(item.id||"")===String(subscription.service_id)&&String(item.duration||"")===String(subscription.duration));
        const offerId=String(original?.offerId||"");
        if(!offerId)return json({error:"Cette ancienne offre ne peut pas être renouvelée automatiquement. Contactez notre assistance."},409);
        const offer=await env.DB.prepare(`SELECT o.id,o.service_id,o.name,o.description,p.price_xaf
          FROM offers o JOIN offer_prices p ON p.offer_id=o.id
          JOIN service_visibility v ON v.service_id=o.service_id AND v.is_enabled=1
          WHERE o.id=? AND o.active=1 AND p.duration=? AND p.price_xaf>0`).bind(offerId,subscription.duration).first();
        if(!offer)return json({error:"Cette formule n'est plus disponible au même tarif. Contactez notre assistance."},409);
        const id=crypto.randomUUID(),price=Number(offer.price_xaf||0);
        const item={id:offer.service_id,offerId:offer.id,name:offer.name,description:offer.description||"",duration:subscription.duration,price};
        await env.DB.prepare(`INSERT INTO orders (id,customer_id,first_name,last_name,whatsapp,items_json,total_xaf,is_test,is_renewal)
          VALUES (?,?,?,?,?,?,?,?,1)`).bind(id,client.id,client.firstName,client.lastName,client.whatsapp,JSON.stringify([item]),price,client.isTest?1:0).run();
        return json({success:true,orderId:id,total:price,items:[item],message:"Votre demande de renouvellement a été enregistrée."},201);
      }catch{return json({error:"Impossible d'enregistrer le renouvellement."},500);}
    }

    if (url.pathname === "/api/client/orders" && request.method === "GET") {
      const client=await getClientSession(request,env);if(!client)return json({error:"Connectez-vous pour consulter vos commandes."},401);
      try{
        await ensureOrdersTable(env);
        const result=await env.DB.prepare("SELECT id,items_json,total_xaf,payment_status,activation_status,created_at FROM orders WHERE customer_id=? ORDER BY created_at DESC").bind(client.id).all(),orders=[];
        for(const row of result.results||[]){
          let items=[];try{items=JSON.parse(row.items_json||"[]");}catch{}
          const subs=await env.DB.prepare("SELECT id,service_name,duration,activation_date,expiration_date,status FROM subscriptions WHERE order_id=? ORDER BY created_at ASC").bind(row.id).all();
          orders.push({id:row.id,total:Number(row.total_xaf||0),status:row.payment_status==="confirmed"?"confirmed":"pending",activationStatus:row.activation_status,createdAt:row.created_at,items:items.map(item=>({name:item.name,duration:item.duration,price:Number(item.price||0)})),subscriptions:(subs.results||[]).map(s=>({id:s.id,serviceName:s.service_name,duration:s.duration,activationDate:s.activation_date,expirationDate:s.expiration_date,status:(()=>{const end=new Date(s.expiration_date+"T23:59:59").getTime();return end<Date.now()?"expired":end<=Date.now()+3*86400000?"expiring":"active";})()}))});
        }
        return json({success:true,orders});
      }catch{return json({error:"Impossible de récupérer vos commandes."},500);}
    }

    // Création d'une commande client
    if (url.pathname === "/api/orders" && request.method === "POST") {
      try {
        const body = await request.json();

        const client=await getClientSession(request,env);
        if(!client)return json({error:"Connectez-vous avant de passer une commande."},401);
        const firstName=client.firstName,lastName=client.lastName,whatsapp=client.whatsapp;
        const items=body.items;

        if (!Array.isArray(items) || items.length === 0) {
          return json(
            { error: "Informations de commande incomplètes." },
            400
          );
        }

        await ensureOrdersTable(env);

        const customer={id:client.id};

        const id = crypto.randomUUID();

        await ensureOffersTable(env);
        await ensureServiceVisibilityTable(env);
        const validDurations=new Set(["1 mois","3 mois","12 mois"]); let total=0; const pricedItems=[];
        for(const item of items){
          const serviceId=String(item?.id||"");const offerId=String(item?.offerId||(serviceId+"-standard"));const duration=String(item?.duration||"");
          if(!validDurations.has(duration))return json({error:"Formule ou durée invalide."},400);
          const row=await env.DB.prepare("SELECT o.id,o.service_id,o.name,o.description,p.price_xaf FROM offers o JOIN offer_prices p ON p.offer_id=o.id JOIN service_visibility v ON v.service_id=o.service_id AND v.is_enabled=1 WHERE o.id=? AND o.active=1 AND p.duration=?").bind(offerId,duration).first();
          if(!row||(serviceId&&row.service_id!==serviceId))return json({error:"Cette formule n'est plus disponible."},400);
          const price=Number(row.price_xaf||0);if(!Number.isSafeInteger(price)||price<=0)return json({error:"Tarif non défini pour "+row.name+" ("+duration+")."},400);
          total+=price;pricedItems.push({id:row.service_id,offerId:row.id,name:row.name,description:row.description||"",duration,price});
        }

        await env.DB.prepare(`
          INSERT INTO orders
          (id, customer_id, first_name, last_name, whatsapp, items_json, total_xaf, is_test)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          id,
          customer.id,
          firstName,
          lastName,
          whatsapp,
          JSON.stringify(pricedItems),
          total,
          client.isTest?1:0
        ).run();

        return json({
          success: true,
          orderId: id,
          message: "Commande enregistrée.",
          total,
          items: pricedItems
        }, 201);

      } catch (error) {
        console.error("STREAM242 order creation error:", error);
        return json(
          { error: "Erreur technique lors de l'enregistrement. Réessayez dans un instant." },
          500
        );
      }
    }

    // Connexion administrateur
    if (url.pathname === "/api/admin/login" && request.method === "POST") {
      try {
        if (
          !env.ADMIN_USERNAME ||
          !env.ADMIN_PASSWORD ||
          !env.ADMIN_SESSION_SECRET
        ) {
          return json(
            { error: "Configuration administrateur incomplète." },
            500
          );
        }

        const body = await request.json();

        const username = String(body.username || "").trim();
        const password = String(body.password || "");

        const validUsername = await sameSecret(
          username,
          env.ADMIN_USERNAME
        );

        const validPassword = await sameSecret(
          password,
          env.ADMIN_PASSWORD
        );

        if (validUsername && validPassword) {
          const token = await createSession(env.ADMIN_SESSION_SECRET, { role: "owner", username });
          return json({ success: true, message: "Connexion réussie.", role: "owner", permissions: ["orders","subscriptions","stock","customers","payments","finance","offers","settings","team"] }, 200, { "Set-Cookie": `stream242_admin=${token}; HttpOnly; Secure; SameSite=Strict; Path=/api/admin; Max-Age=86400` });
        }
        await ensureAdminUsersTable(env);
        const staff = await env.DB.prepare("SELECT id,username,display_name,password_hash,password_salt,permissions_json FROM admin_users WHERE username=? AND active=1").bind(username).first();
        if (!staff || await hashAdminPassword(password, staff.password_salt) !== staff.password_hash) return json({error:"Identifiant ou mot de passe incorrect."},401);
        const permissions = JSON.parse(staff.permissions_json || "[]");
        const token = await createSession(env.ADMIN_SESSION_SECRET, { role:"staff", adminId:staff.id, username:staff.username, displayName:staff.display_name });

        return json({ success:true, message:"Connexion réussie.", role:"staff", permissions }, 200, { "Set-Cookie": `stream242_admin=${token}; HttpOnly; Secure; SameSite=Strict; Path=/api/admin; Max-Age=86400` });

      } catch (error) {
        return json(
          { error: "Impossible de se connecter." },
          500
        );
      }
    }


    if (url.pathname === "/api/admin/restore" && request.method === "POST") {
      const payload = await getSessionPayload(request, env.ADMIN_SESSION_SECRET || "");
      if (!payload || payload.role !== "owner" || !(await requireAdmin(request,env))) return json({error:"Réservé au propriétaire."},403);
      try {
        const body = await request.json();
        const allowed = new Set(["orders","customers","finance","stock"]);
        const selected = Array.isArray(body.categories) ? [...new Set(body.categories.filter(x => allowed.has(x)))] : [];
        if (!selected.length) return json({error:"Sélectionne au moins une rubrique à réinitialiser."},400);
        await ensureOrdersTable(env);
        await ensureFinanceTable(env);
        await ensureStockTables(env);
        const statements = [];
        if (selected.includes("orders")) {
          statements.push(
            env.DB.prepare("DELETE FROM order_history"),
            env.DB.prepare("DELETE FROM subscriptions"),
            env.DB.prepare("DELETE FROM payments"),
            env.DB.prepare("DELETE FROM orders"),
            env.DB.prepare("DELETE FROM sqlite_sequence WHERE name='order_history'")
          );
        }
        if (selected.includes("customers")) statements.push(env.DB.prepare("DELETE FROM customers"));
        if (selected.includes("finance")) statements.push(env.DB.prepare("DELETE FROM finance_entries"));
        if (selected.includes("stock")) statements.push(
          env.DB.prepare("DELETE FROM stock_rental_history"),
          env.DB.prepare("DELETE FROM stock_profiles"),
          env.DB.prepare("DELETE FROM stock_accounts")
        );
        await env.DB.batch(statements);
        return json({success:true,message:"Réinitialisation effectuée.",categories:selected});
      } catch(error) {
        const detail=String(error?.message||error||"Erreur inconnue").slice(0,200);
        console.error("STREAM242 restore error:",detail);
        return json({error:"Réinitialisation impossible : "+detail},500);
      }
    }

    if (url.pathname === "/api/admin/team" && (request.method === "GET" || request.method === "POST" || request.method === "PUT" || request.method === "DELETE")) {
      const payload = await getSessionPayload(request, env.ADMIN_SESSION_SECRET || "");
      if (!payload || payload.role !== "owner" || !(await requireAdmin(request,env))) return json({error:"Réservé au propriétaire."},403);
      try {
        await ensureAdminUsersTable(env);
        if (request.method === "GET") {
          const result=await env.DB.prepare("SELECT id,username,display_name,permissions_json,active,created_at FROM admin_users ORDER BY created_at DESC").all();
          return json({success:true,admins:(result.results||[]).map(u=>({id:u.id,username:u.username,displayName:u.display_name,permissions:JSON.parse(u.permissions_json||"[]"),active:Number(u.active)===1,createdAt:u.created_at}))});
        }
        const body=await request.json();
        if (request.method === "POST") {
          const username=String(body.username||"").trim().toLowerCase(), displayName=String(body.displayName||"").trim(), password=String(body.password||""), permissions=Array.isArray(body.permissions)?body.permissions.filter(p=>ADMIN_PERMISSION_KEYS.includes(p)):[];
          if (!/^[a-z0-9._-]{3,32}$/.test(username) || !displayName || password.length<12 || !permissions.length) return json({error:"Identifiant invalide, nom requis, mot de passe de 12 caractères minimum et au moins un droit sont nécessaires."},400);
          const salt=crypto.randomUUID()+crypto.randomUUID(), hash=await hashAdminPassword(password,salt), id=crypto.randomUUID();
          await env.DB.prepare("INSERT INTO admin_users (id,username,display_name,password_hash,password_salt,permissions_json) VALUES (?,?,?,?,?,?)").bind(id,username,displayName,hash,salt,JSON.stringify(permissions)).run();
          return json({success:true,message:"Administrateur créé."},201);
        }
        const id=String(body.id||"").trim(); if(!id) return json({error:"Administrateur introuvable."},400);
        if (request.method === "DELETE") { await env.DB.prepare("UPDATE admin_users SET active=0,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(id).run(); return json({success:true,message:"Accès désactivé."}); }
        const permissions=Array.isArray(body.permissions)?body.permissions.filter(p=>ADMIN_PERMISSION_KEYS.includes(p)):[];
        if (!permissions.length) return json({error:"Sélectionne au moins un droit."},400);
        await env.DB.prepare("UPDATE admin_users SET permissions_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(JSON.stringify(permissions),id).run();
        return json({success:true,message:"Permissions mises à jour."});
      } catch(error) { const detail=String(error?.message||error||"Erreur inconnue").slice(0,240); console.error("STREAM242 admin team error:",detail); if(detail.includes("UNIQUE")) return json({error:"Cet identifiant est déjà utilisé."},409); return json({error:"Gestion des administrateurs indisponible : "+detail},500); }
    }

    // Vérification de session
    if (url.pathname === "/api/admin/session" && request.method === "GET") {
      const payload = await getSessionPayload(request, env.ADMIN_SESSION_SECRET || "");
      if (!payload) return json({authenticated:false});
      if (payload.role === "owner") return json({authenticated:true,role:"owner",username:payload.username,permissions:["orders","subscriptions","stock","customers","payments","finance","offers","settings","team"]});
      try {
        await ensureAdminUsersTable(env);
        const user = await env.DB.prepare("SELECT display_name,permissions_json FROM admin_users WHERE id=? AND active=1").bind(payload.adminId).first();
        if (!user) return json({authenticated:false});
        const permissions=JSON.parse(user.permissions_json||"[]");
        if (!permissions.length) return json({authenticated:false});
        return json({authenticated:true,role:"staff",username:payload.username,displayName:user.display_name||payload.username,permissions});
      } catch { return json({authenticated:false}); }
    }

    // Déconnexion
    if (url.pathname === "/api/admin/logout" && request.method === "POST") {
      return json(
        { success: true },
        200,
        {
          "Set-Cookie":
            "stream242_admin=; HttpOnly; Secure; SameSite=Strict; Path=/api/admin; Max-Age=0"
        }
      );
    }

    if (url.pathname === "/api/admin/settings" && request.method === "GET") {
      if (!(await requireAdmin(request,env))) return json({error:"Accès non autorisé."},401);
      try { await ensureSettingsTable(env); const row=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='whatsapp_business'").first(); return json({success:true,whatsappBusiness:row?.setting_value||"242067224345"}); }
      catch { return json({error:"Chargement des paramètres impossible."},500); }
    }
    if (url.pathname === "/api/admin/settings" && request.method === "PUT") {
      if (!(await requireAdmin(request,env))) return json({error:"Accès non autorisé."},401);
      try {
        const body=await request.json(); let number=String(body.whatsappBusiness||"").replace(/[^0-9]/g,"");
        if(number.startsWith("00")) number=number.slice(2);
        if(number.startsWith("0")&&number.length===9) number="242"+number;
        if(!/^242[0-9]{9}$/.test(number)) return json({error:"Saisissez un numéro congolais valide avec 9 chiffres après +242."},400);
        await ensureSettingsTable(env);
        await env.DB.prepare("INSERT INTO app_settings (setting_key,setting_value,updated_at) VALUES ('whatsapp_business',?,CURRENT_TIMESTAMP) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=CURRENT_TIMESTAMP").bind(number).run();
        return json({success:true,whatsappBusiness:number,message:"Numéro WhatsApp enregistré."});
      } catch { return json({error:"Enregistrement du numéro impossible."},500); }
    }
    // Gestion des paiements et des activations
    if (
      url.pathname === "/api/admin/orders/update" &&
      request.method === "POST"
    ) {
      if (!(await requireAdmin(request, env))) {
        return json({ error: "Accès non autorisé." }, 401);
      }

      try {
        await ensureOrdersTable(env);

        const body = await request.json();

        const orderId = String(body.orderId || "").trim();
        const action = String(body.action || "").trim();

        if (!orderId || !["confirm_payment", "activate", "activate_item", "select_profile"].includes(action)) {
          return json({ error: "Action ou commande invalide." }, 400);
        }

        const order = await env.DB.prepare(`
          SELECT
            id,
            first_name,
            last_name,
            whatsapp,
            customer_id,
            items_json,
            total_xaf,
            payment_status,
            activation_status,
            is_test,
            is_renewal
          FROM orders
          WHERE id = ?
        `).bind(orderId).first();

        if (!order) {
          return json({ error: "Commande introuvable." }, 404);
        }

        if(action==="select_profile"){
          if(Number(order.is_test||0)===1)return json({error:"Une commande de test ne réserve jamais de profil réel."},409);
          let items=[];try{items=JSON.parse(order.items_json||"[]");}catch{}
          const itemIndex=Number(body.itemIndex),profileId=String(body.stockProfileId||"").trim();
          if(!Number.isInteger(itemIndex)||itemIndex<0||itemIndex>=items.length)return json({error:"Abonnement introuvable dans cette commande."},400);
          const item=items[itemIndex];
          if(item.activationStatus==="activated")return json({error:"Cet abonnement est déjà activé."},409);
          if(profileId&&items.some((other,index)=>index!==itemIndex&&other.stockProfileId===profileId&&other.activationStatus!=="activated"))return json({error:"Ce profil est déjà sélectionné pour un autre abonnement de cette commande."},409);
          if(profileId){
            await ensureStockTables(env);
            const profile=await env.DB.prepare("SELECT p.id,p.profile_label,a.service_id FROM stock_profiles p JOIN stock_accounts a ON a.id=p.account_id WHERE p.id=? AND p.status='available'").bind(profileId).first();
            if(!profile)return json({error:"Ce profil n'est plus disponible. Actualise la commande."},409);
            if(profile.service_id!==String(item.id||""))return json({error:"Le profil choisi ne correspond pas au service commandé."},400);
            item.stockProfileId=profileId;item.stockProfileLabel=profile.profile_label;
          }else{delete item.stockProfileId;delete item.stockProfileLabel;}
          await env.DB.prepare("UPDATE orders SET items_json=? WHERE id=? AND payment_status IN ('pending','confirmed')").bind(JSON.stringify(items),orderId).run();
          return json({success:true,message:profileId?"Choix du profil enregistré.":"Choix du profil retiré."});
        }

        if (action === "confirm_payment") {
          if (order.payment_status === "confirmed") {
            return json({
              error: "Le paiement est déjà confirmé."
            }, 409);
          }

          if (order.payment_status !== "pending") {
            return json({
              error: "Statut de paiement invalide."
            }, 409);
          }

          await env.DB.batch([
            env.DB.prepare(`
              UPDATE orders SET payment_status = 'confirmed', status = 'paid'
              WHERE id = ? AND payment_status = 'pending'
            `).bind(orderId),
            env.DB.prepare(`
              INSERT INTO payments
                (id, order_id, customer_id, amount_xaf, method, status, paid_at)
              VALUES (?, ?, ?, ?, 'Validation manuelle', 'confirmed', CURRENT_TIMESTAMP)
            `).bind(crypto.randomUUID(), orderId, order.customer_id, Number(order.total_xaf || 0)),
            env.DB.prepare(`
              INSERT INTO order_history (order_id, action) VALUES (?, ?)
            `).bind(orderId, "Paiement confirmé")
          ]);

          return json({
            success: true,
            message: "Paiement confirmé."
          });
        }

        if (action === "activate_item") {
          if (order.payment_status !== "confirmed") return json({error:"Le paiement doit être confirmé avant l'activation."},409);
          const itemIndex=Number(body.itemIndex); let items=[];
          try { items=JSON.parse(order.items_json||"[]"); } catch {}
          if (!Number.isInteger(itemIndex)||itemIndex<0||itemIndex>=items.length) return json({error:"Abonnement introuvable dans cette commande."},400);
          const item=items[itemIndex];
          if (item.activationStatus==="activated"||(order.activation_status==="activated"&&!item.activationStatus)) return json({error:"Cet abonnement est déjà activé."},409);
          const activationDate=currentSqlDate(); let subscription;
          try { subscription=makeSubscription(order,item,activationDate,crypto.randomUUID()); }
          catch(error){return json({error:error.message||"Durée d'abonnement invalide."},400);}
          const testOrder=Number(order.is_test||0)===1;
          const stockProfileId=testOrder?"":String(body.stockProfileId||item.stockProfileId||"").trim();
          let reservedProfile=null;
          if(!testOrder){
            await ensureStockTables(env);
            const serviceStock=await env.DB.prepare("SELECT COUNT(*) AS total FROM stock_accounts WHERE service_id=?").bind(String(item.id||"")).first();
            if(Number(serviceStock?.total||0)>0&&!stockProfileId)return json({error:"Choisis un profil disponible dans le stock avant d'activer cet abonnement."},409);
            if(stockProfileId){
              const profile=await env.DB.prepare("SELECT p.id,p.profile_label,a.service_id FROM stock_profiles p JOIN stock_accounts a ON a.id=p.account_id WHERE p.id=?").bind(stockProfileId).first();
              if(!profile||profile.service_id!==String(item.id||""))return json({error:"Le profil choisi ne correspond pas au service commandé."},400);
              const rentalStart=new Date().toLocaleDateString("en-CA",{timeZone:"Africa/Brazzaville"});
              const rentalEnd=subscription.expirationDate.slice(0,10);
              const reserved=await env.DB.prepare("UPDATE stock_profiles SET status='rented',customer_name=?,customer_whatsapp=?,rental_start=?,rental_end=?,assigned_at=CURRENT_TIMESTAMP WHERE id=? AND status='available'").bind((order.first_name+" "+order.last_name).trim(),order.whatsapp,rentalStart,rentalEnd,stockProfileId).run();
              if(!reserved.meta?.changes)return json({error:"Ce profil vient d'être attribué ou n'est plus disponible. Actualise le stock."},409);
              reservedProfile={id:stockProfileId,label:profile.profile_label};
              item.stockProfileId=stockProfileId;
              item.stockProfileLabel=profile.profile_label;
              subscription.stockProfileId=stockProfileId;
              subscription.stockProfileLabel=profile.profile_label;
            }
          }
          item.activationStatus="activated"; item.activatedAt=activationDate;
          const allActivated=items.every(entry=>entry.activationStatus==="activated");
          try{
            await env.DB.batch([
              env.DB.prepare("UPDATE orders SET items_json=?,activation_status=?,status=? WHERE id=? AND payment_status='confirmed'").bind(JSON.stringify(items),allActivated?"activated":"pending",allActivated?"active":"paid",orderId),
              subscriptionInsert(env,subscription),
              env.DB.prepare("INSERT INTO order_history (order_id,action) VALUES (?,?)").bind(orderId,"Abonnement activé : "+String(item.name||item.id||"Service")+" — "+String(item.duration||"")+(reservedProfile?" · Profil "+reservedProfile.label:""))
            ]);
          }catch(error){
            if(reservedProfile)await env.DB.prepare("UPDATE stock_profiles SET status='available',customer_name='',customer_whatsapp='',rental_start=NULL,rental_end=NULL,assigned_at=NULL WHERE id=? AND status='rented' AND customer_whatsapp=?").bind(reservedProfile.id,order.whatsapp).run();
            throw error;
          }
          return json({success:true,message:reservedProfile?"Abonnement activé et profil attribué.":"Abonnement activé.",allActivated,subscriptionsCreated:1,stockAssigned:Boolean(reservedProfile)});
        }
        if (action === "activate") {
          if (order.payment_status !== "confirmed") return json({error:"Le paiement doit être confirmé avant l'activation."},409);
          if (order.activation_status === "activated") return json({error:"Cette commande est déjà activée."},409);
          let items=[]; try { items=JSON.parse(order.items_json||"[]"); } catch {}
          if (!Array.isArray(items)||!items.length) return json({error:"Cette commande ne contient aucun abonnement."},400);
          const testOrder=Number(order.is_test||0)===1;
          if(!testOrder){
            await ensureStockTables(env);
            for(const item of items){if(item.activationStatus==="activated")continue;const managed=await env.DB.prepare("SELECT COUNT(*) AS total FROM stock_accounts WHERE service_id=?").bind(String(item.id||"")).first();if(Number(managed?.total||0)>0)return json({error:"Active les abonnements individuellement pour choisir un profil de stock."},409);}
          }
          const activationDate=currentSqlDate(),subscriptions=[];
          try { items.forEach(item=>{if(item.activationStatus==="activated")return;subscriptions.push(makeSubscription(order,item,activationDate,crypto.randomUUID()));item.activationStatus="activated";item.activatedAt=activationDate;}); }
          catch(error){return json({error:error.message||"Durée d'abonnement invalide."},400);}
          const statements=[
            env.DB.prepare("UPDATE orders SET items_json=?,activation_status='activated',status='active' WHERE id=? AND payment_status='confirmed'").bind(JSON.stringify(items),orderId),
            env.DB.prepare("INSERT INTO order_history (order_id,action) VALUES (?,?)").bind(orderId,"Tous les abonnements activés")
          ];
          subscriptions.forEach(subscription=>statements.push(subscriptionInsert(env,subscription)));
          await env.DB.batch(statements);
          return json({success:true,message:"Abonnements activés.",subscriptionsCreated:subscriptions.length});
        }

      } catch (error) {
        return json(
          { error: "Impossible de mettre à jour la commande." },
          500
        );
      }
    }

    // Historique d'une commande
    if (
      url.pathname === "/api/admin/orders/history" &&
      request.method === "GET"
    ) {
      if (!(await requireAdmin(request, env))) {
        return json({ error: "Accès non autorisé." }, 401);
      }

      try {
        await ensureOrdersTable(env);

        const orderId = url.searchParams.get("orderId");

        if (!orderId) {
          return json({ error: "Identifiant de commande manquant." }, 400);
        }

        const result = await env.DB.prepare(`
          SELECT action, created_at
          FROM order_history
          WHERE order_id = ?
          ORDER BY created_at DESC
        `).bind(orderId).all();

        const history = (result.results || []).map(row => ({
          action: row.action,
          createdAt: row.created_at
        }));

        return json({
          success: true,
          history
        });

      } catch (error) {
        return json(
          { error: "Impossible de récupérer l'historique." },
          500
        );
      }
    }

    // Consultation des abonnements
    if (
      url.pathname === "/api/admin/subscriptions" &&
      request.method === "GET"
    ) {
      if (!(await requireAdmin(request, env))) {
        return json({ error: "Accès non autorisé." }, 401);
      }

      try {
        await ensureOrdersTable(env);

        // Récupération des anciennes activations
        await migrateActivatedOrders(env);

        const result = await env.DB.prepare(`
          SELECT
            s.id,s.order_id,s.service_id,s.service_name,s.duration,s.first_name,s.last_name,s.whatsapp,
            s.activation_date,s.expiration_date,s.price_xaf,s.reminder_sent_at,s.stock_profile_id,s.stock_profile_label,s.created_at,
            COALESCE(o.is_test,0) AS is_test
          FROM subscriptions s LEFT JOIN orders o ON o.id=s.order_id
          ORDER BY s.expiration_date ASC
        `).all();

        const now = Date.now();
        const sevenDays = 7 * 24 * 60 * 60 * 1000;

        const subscriptions = (result.results || []).map(row => {
          const expiration = new Date(
            String(row.expiration_date).replace(" ", "T") + "Z"
          ).getTime();

          const difference = expiration - now;

          let status = "active";

          if (difference <= 0) {
            status = "expired";
          } else if (difference <= sevenDays) {
            status = "expiring";
          }

          return {
            id: row.id,
            orderId: row.order_id,
            serviceId: row.service_id,
            serviceName: row.service_name,
            duration: row.duration,
            firstName: row.first_name,
            lastName: row.last_name,
            whatsapp: row.whatsapp,
            activationDate: row.activation_date,
            expirationDate: row.expiration_date,
            price: row.price_xaf,
            status,
            stockProfileId: row.stock_profile_id,
            stockProfileLabel: row.stock_profile_label,
            reminderSentAt: row.reminder_sent_at,
            isTest:Number(row.is_test||0)===1,
            createdAt: row.created_at
          };
        });

        const businessSubscriptions=subscriptions.filter(s=>!s.isTest);
        return json({
          success: true,
          subscriptions,
          stats: {
            total: businessSubscriptions.length,
            active: businessSubscriptions.filter(s => s.status === "active").length,
            expiring: businessSubscriptions.filter(s => s.status === "expiring").length,
            expired: businessSubscriptions.filter(s => s.status === "expired").length
          }
        });

      } catch (error) {
        return json(
          { error: "Impossible de récupérer les abonnements." },
          500
        );
      }
    }


    // Stock des comptes sources et des profils louables
    if (url.pathname === "/api/admin/stock" && request.method === "GET") {
      if (!(await requireAdmin(request,env))) return json({error:"Accès non autorisé."},401);
      try {
        await ensureStockTables(env);
        await releaseExpiredStockProfiles(env);
        const rows=await env.DB.prepare(`SELECT a.id AS account_id,a.service_id,a.account_label,a.login,a.password,a.notes,a.created_at AS account_created_at,p.id AS profile_id,p.profile_label,p.status,p.customer_name,p.customer_whatsapp,p.rental_start,p.rental_end,p.assigned_at FROM stock_accounts a LEFT JOIN stock_profiles p ON p.account_id=a.id ORDER BY a.created_at DESC,p.created_at ASC`).all();
        const map=new Map();for(const row of rows.results||[]){if(!map.has(row.account_id))map.set(row.account_id,{id:row.account_id,serviceId:row.service_id,accountLabel:row.account_label,login:row.login,password:row.password,notes:row.notes,createdAt:row.account_created_at,profiles:[]});if(row.profile_id)map.get(row.account_id).profiles.push({id:row.profile_id,profileLabel:row.profile_label,status:row.status,customerName:row.customer_name,customerWhatsapp:row.customer_whatsapp,rentalStart:row.rental_start,rentalEnd:row.rental_end,assignedAt:row.assigned_at});}
        const accounts=Array.from(map.values()),profiles=accounts.flatMap(a=>a.profiles);
        return json({success:true,accounts,stats:{available:profiles.filter(p=>p.status==="available").length,rented:profiles.filter(p=>p.status==="rented").length}});
      }catch(error){return json({error:"Impossible de récupérer le stock."},500);}
    }
    if (url.pathname === "/api/admin/stock" && request.method === "POST") {
      if (!(await requireAdmin(request,env))) return json({error:"Accès non autorisé."},401);
      try {
        await ensureStockTables(env);const body=await request.json(),action=String(body.action||"");
        const services=new Set(["netflix","disney","youtube","spotify","apple","canva","prime"]);
        if(action==="create_account"){
          const serviceId=String(body.serviceId||""),accountLabel=String(body.accountLabel||"").trim(),login=String(body.login||"").trim(),password=String(body.password||""),notes=String(body.notes||"").trim(),count=Number(body.profileCount);
          if(!services.has(serviceId)||!accountLabel||accountLabel.length>100||!login||login.length>180||!password||password.length>180||!Number.isInteger(count)||count<1||count>20||notes.length>300)return json({error:"Vérifie les informations du compte et le nombre de profils (1 à 20)."},400);
          const id=crypto.randomUUID(),statements=[env.DB.prepare("INSERT INTO stock_accounts (id,service_id,account_label,login,password,notes) VALUES (?,?,?,?,?,?)").bind(id,serviceId,accountLabel,login,password,notes)];
          for(let i=1;i<=count;i++)statements.push(env.DB.prepare("INSERT INTO stock_profiles (id,account_id,profile_label) VALUES (?,?,?)").bind(crypto.randomUUID(),id,"Profil "+i));
          await env.DB.batch(statements);return json({success:true},201);
        }
        if(action==="rent"){
          const id=String(body.profileId||""),name=String(body.customerName||"").trim(),phone=String(body.customerWhatsapp||"").trim(),start=String(body.rentalStart||""),end=String(body.rentalEnd||"");
          if(!id||!name||name.length>120||!phone||phone.length>40||!/^\d{4}-\d{2}-\d{2}$/.test(start)||!/^\d{4}-\d{2}-\d{2}$/.test(end)||end<start)return json({error:"Renseigne un client,son WhatsApp et des dates valides."},400);
          const result=await env.DB.prepare("UPDATE stock_profiles SET status='rented',customer_name=?,customer_whatsapp=?,rental_start=?,rental_end=?,assigned_at=CURRENT_TIMESTAMP WHERE id=? AND status='available'").bind(name,phone,start,end,id).run();
          if(!result.meta?.changes)return json({error:"Ce profil n'est plus disponible."},409);return json({success:true});
        }
        if(action==="release"){
          const id=String(body.profileId||""),p=await env.DB.prepare("SELECT id,customer_name,customer_whatsapp,rental_start,rental_end,assigned_at FROM stock_profiles WHERE id=? AND status='rented'").bind(id).first();
          if(!p)return json({error:"Location introuvable ou déjà terminée."},404);
          await env.DB.batch([env.DB.prepare("INSERT INTO stock_rental_history (id,profile_id,customer_name,customer_whatsapp,rental_start,rental_end,assigned_at,released_at) VALUES (?,?,?,?,?,?,?,CURRENT_TIMESTAMP)").bind(crypto.randomUUID(),p.id,p.customer_name,p.customer_whatsapp,p.rental_start,p.rental_end,p.assigned_at),env.DB.prepare("UPDATE stock_profiles SET status='available',customer_name='',customer_whatsapp='',rental_start=NULL,rental_end=NULL,assigned_at=NULL WHERE id=? AND status='rented'").bind(id)]);
          return json({success:true});
        }
        if(action==="delete_account"){
          const id=String(body.accountId||"");if(!id)return json({error:"Compte source introuvable."},400);
          const rented=await env.DB.prepare("SELECT COUNT(*) AS total FROM stock_profiles WHERE account_id=? AND status='rented'").bind(id).first();
          if(Number(rented?.total||0)>0)return json({error:"Termine d'abord les locations de ce compte."},409);
          await env.DB.batch([env.DB.prepare("DELETE FROM stock_profiles WHERE account_id=?").bind(id),env.DB.prepare("DELETE FROM stock_accounts WHERE id=?").bind(id)]);return json({success:true});
        }
        return json({error:"Action de stock inconnue."},400);
      }catch(error){return json({error:"Impossible d'effectuer cette opération sur le stock."},500);}
    }

    // Disponibilité globale des services dans la boutique
    if (url.pathname === "/api/admin/service-visibility" && request.method === "GET") {
      if (!(await requireAdmin(request,env))) return json({error:"Accès non autorisé."},401);
      try {
        await ensureServiceVisibilityTable(env);
        const result=await env.DB.prepare("SELECT service_id,is_enabled FROM service_visibility ORDER BY service_id").all();
        return json({success:true,services:(result.results||[]).map(row=>({serviceId:row.service_id,enabled:Boolean(row.is_enabled)}))});
      } catch { return json({error:"Chargement des disponibilités impossible."},500); }
    }
    if (url.pathname === "/api/admin/service-visibility" && request.method === "PUT") {
      if (!(await requireAdmin(request,env))) return json({error:"Accès non autorisé."},401);
      try {
        const body=await request.json(),serviceId=String(body.serviceId||"");
        const enabled=body.enabled;
        const services=new Set(["netflix","disney","youtube","spotify","apple","canva","prime"]);
        if(!services.has(serviceId)||typeof enabled!=="boolean") return json({error:"Disponibilité invalide."},400);
        await ensureServiceVisibilityTable(env);
        await env.DB.prepare("INSERT INTO service_visibility(service_id,is_enabled,updated_at) VALUES(?,?,CURRENT_TIMESTAMP) ON CONFLICT(service_id) DO UPDATE SET is_enabled=excluded.is_enabled,updated_at=CURRENT_TIMESTAMP").bind(serviceId,enabled?1:0).run();
        return json({success:true,message:enabled?"Service réactivé dans la boutique.":"Service masqué dans la boutique."});
      } catch { return json({error:"Modification de la disponibilité impossible."},500); }
    }

    // Gestion des tarifs des abonnements
    if (url.pathname === "/api/admin/prices" && request.method === "GET") {
      if (!(await requireAdmin(request,env))) return json({error:"Accès non autorisé."},401);
      try { await ensurePricesTable(env); const result=await env.DB.prepare("SELECT service_id,duration,price_xaf FROM subscription_prices ORDER BY service_id,duration").all(); return json({success:true,prices:(result.results||[]).map(row=>({serviceId:row.service_id,duration:row.duration,price:Number(row.price_xaf||0)}))}); } catch { return json({error:"Chargement impossible."},500); }
    }
    if (url.pathname === "/api/admin/prices" && request.method === "PUT") {
      if (!(await requireAdmin(request,env))) return json({error:"Accès non autorisé."},401);
      try { const body=await request.json(); if(!Array.isArray(body.prices)||body.prices.length!==21) return json({error:"Les 21 tarifs sont requis."},400); await ensurePricesTable(env); const services=new Set(["netflix","disney","youtube","spotify","apple","canva","prime"]); const durations=new Set(["1 mois","3 mois","12 mois"]); const seen=new Set(); const statements=[]; for(const item of body.prices){const serviceId=String(item?.serviceId||"");const duration=String(item?.duration||"");const price=Number(item?.price);const key=serviceId+"|"+duration;if(!services.has(serviceId)||!durations.has(duration)||!Number.isSafeInteger(price)||price<0||seen.has(key))return json({error:"Tarif invalide."},400);seen.add(key);statements.push(env.DB.prepare("INSERT INTO subscription_prices(service_id,duration,price_xaf,updated_at) VALUES(?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(service_id,duration) DO UPDATE SET price_xaf=excluded.price_xaf,updated_at=CURRENT_TIMESTAMP").bind(serviceId,duration,price));} if(seen.size!==21)return json({error:"Tarifs incomplets."},400); await env.DB.batch(statements); return json({success:true,message:"Tarifs enregistrés."}); } catch { return json({error:"Enregistrement impossible."},500); }
    }

    // Gestion des formules commerciales
    if (url.pathname === "/api/admin/offers" && request.method === "GET") {
      if (!(await requireAdmin(request,env))) return json({error:"Accès non autorisé."},401);
      try {
        await ensureOffersTable(env);
        const result=await env.DB.prepare("SELECT o.id,o.service_id,o.name,o.description,o.active,p.duration,p.price_xaf FROM offers o LEFT JOIN offer_prices p ON p.offer_id=o.id ORDER BY o.service_id,o.sort_order,o.created_at,p.duration").all();
        const map=new Map();
        for(const r of result.results||[]){if(!map.has(r.id))map.set(r.id,{id:r.id,serviceId:r.service_id,name:r.name,description:r.description,active:Boolean(r.active),prices:{}});if(r.duration)map.get(r.id).prices[r.duration]=Number(r.price_xaf||0);}
        return json({success:true,offers:Array.from(map.values())});
      }catch{return json({error:"Chargement des formules impossible."},500);}
    }
    if (url.pathname === "/api/admin/offers" && request.method === "PUT") {
      if (!(await requireAdmin(request,env))) return json({error:"Accès non autorisé."},401);
      try {
        const body=await request.json();if(!Array.isArray(body.offers)||!body.offers.length||body.offers.length>100)return json({error:"Catalogue invalide."},400);
        await ensureOffersTable(env);
        const services=new Set(["netflix","disney","youtube","spotify","apple","canva","prime"]);const durations=["1 mois","3 mois","12 mois"];const ids=new Set();const statements=[];
        for(let i=0;i<body.offers.length;i++){
          const o=body.offers[i];const id=String(o?.id||"");const serviceId=String(o?.serviceId||"");const name=String(o?.name||"").trim();const description=String(o?.description||"").trim();
          if(!/^[a-z0-9-]{3,80}$/.test(id)||ids.has(id)||!services.has(serviceId)||!name||name.length>80||description.length>500)return json({error:"Une formule contient des informations invalides."},400);
          ids.add(id);statements.push(env.DB.prepare("INSERT INTO offers(id,service_id,name,description,active,sort_order,updated_at) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(id) DO UPDATE SET service_id=excluded.service_id,name=excluded.name,description=excluded.description,active=excluded.active,sort_order=excluded.sort_order,updated_at=CURRENT_TIMESTAMP").bind(id,serviceId,name,description,o.active===false?0:1,i));
          for(const d of durations){const price=Number(o.prices?.[d]??0);if(!Number.isSafeInteger(price)||price<0)return json({error:"Tarifs invalides."},400);statements.push(env.DB.prepare("INSERT INTO offer_prices(offer_id,duration,price_xaf,updated_at) VALUES(?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(offer_id,duration) DO UPDATE SET price_xaf=excluded.price_xaf,updated_at=CURRENT_TIMESTAMP").bind(id,d,price));}
        }
        await env.DB.batch(statements);return json({success:true,message:"Formules enregistrées."});
      }catch{return json({error:"Enregistrement des formules impossible."},500);}
    }

    // Liste des commandes administrateur
    if (
      url.pathname === "/api/admin/orders" &&
      request.method === "GET"
    ) {
      if (!(await requireAdmin(request, env))) {
        return json({ error: "Accès non autorisé." }, 401);
      }

      try {
        await ensureOrdersTable(env);

        const result = await env.DB.prepare(`
          SELECT
            id,
            first_name,
            last_name,
            whatsapp,
            items_json,
            total_xaf,
            status,
            payment_status,
            activation_status,
            is_test,
            created_at
          FROM orders
          ORDER BY created_at DESC
        `).all();

        const orders = (result.results || []).map(row => {
          let items = [];

          try {
            items = JSON.parse(row.items_json || "[]");
          } catch {}

          if (row.activation_status === "activated") items = items.map(item => ({...item,activationStatus:"activated"}));
          else items = items.map(item => ({...item,activationStatus:item.activationStatus||"pending"}));
          return {
            id: row.id,
            firstName: row.first_name,
            lastName: row.last_name,
            whatsapp: row.whatsapp,
            items,
            total: row.total_xaf,
            status: row.status,
            paymentStatus: row.payment_status,
            activationStatus: row.activation_status,
            isTest: Number(row.is_test||0)===1,
            isRenewal: Number(row.is_renewal||0)===1,
            createdAt: row.created_at
          };
        });

        await releaseExpiredStockProfiles(env);
        const stockRows=await env.DB.prepare(`
          SELECT p.id AS profile_id,p.profile_label,a.service_id,a.account_label
          FROM stock_profiles p JOIN stock_accounts a ON a.id=p.account_id
          WHERE p.status='available'
          ORDER BY a.service_id,a.account_label,p.created_at
        `).all();
        const stockCounts=await env.DB.prepare("SELECT service_id,COUNT(*) AS total FROM stock_accounts GROUP BY service_id").all();
        return json({
          success: true,
          orders,
          availableStockProfiles:(stockRows.results||[]).map(row=>({id:row.profile_id,profileLabel:row.profile_label,serviceId:row.service_id,accountLabel:row.account_label})),
          stockServices:(stockCounts.results||[]).map(row=>({serviceId:row.service_id,accountsCount:Number(row.total||0)}))
        });

      } catch (error) {
        return json(
          { error: "Impossible de récupérer les commandes." },
          500
        );
      }
    }


    // Liste des clients
    if (url.pathname === "/api/admin/customers" && request.method === "GET") {
      if (!(await requireAdmin(request, env))) return json({ error: "Accès non autorisé." }, 401);
      try {
        await ensureOrdersTable(env);
        await ensureClientAuthTables(env);
        const result = await env.DB.prepare(`
          SELECT customers.id, customers.first_name, customers.last_name, customers.whatsapp,
            customers.created_at, customers.updated_at, client_auth.customer_id AS account_id,
            COALESCE(client_auth.is_test,0) AS is_test,
            COUNT(DISTINCT orders.id) AS orders_count,
            COUNT(DISTINCT CASE WHEN COALESCE(orders.is_test,0)=0 THEN orders.id END) AS real_orders_count,
            COALESCE(SUM(CASE WHEN orders.payment_status = 'confirmed' AND COALESCE(orders.is_test,0)=0 THEN orders.total_xaf ELSE 0 END), 0) AS paid_total,
            MAX(orders.created_at) AS last_order_at
          FROM customers
          LEFT JOIN client_auth ON client_auth.customer_id=customers.id
          LEFT JOIN orders ON orders.customer_id = customers.id
          GROUP BY customers.id ORDER BY customers.updated_at DESC, customers.created_at DESC
        `).all();
        return json({ success: true, customers: (result.results || []).map(row => ({
          id: row.id, firstName: row.first_name, lastName: row.last_name, whatsapp: row.whatsapp,
          createdAt: row.created_at, updatedAt: row.updated_at, ordersCount: Number(row.orders_count || 0), realOrdersCount:Number(row.real_orders_count||0),
          paidTotal: Number(row.paid_total || 0), lastOrderAt: row.last_order_at,
          hasClientAccount:Boolean(row.account_id), isTest:Number(row.is_test||0)===1
        })) });
      } catch (error) { return json({ error: "Impossible de récupérer les clients." }, 500); }
    }

    if (url.pathname === "/api/admin/analytics" && request.method === "GET") {
      if(!(await requireAdmin(request,env)))return json({error:"Accès non autorisé."},401);
      try{
        await ensureOrdersTable(env);await ensureAnalyticsTables(env);await ensureClientAuthTables(env);
        const [audience,registrations,buyers,orders,revenue,repeatBuyers,activeSubs,renewals,averageBasket,monthlyAudience,monthlyRegistrations,monthlySales]=await Promise.all([
          env.DB.prepare("SELECT COUNT(*) AS visits,COUNT(DISTINCT visitor_id) AS visitors FROM site_visits").first(),
          env.DB.prepare("SELECT COUNT(*) AS total FROM client_registration_events WHERE COALESCE(is_test,0)=0").first(),
          env.DB.prepare("SELECT COUNT(DISTINCT customer_id) AS total FROM orders WHERE payment_status='confirmed' AND COALESCE(is_test,0)=0").first(),
          env.DB.prepare("SELECT COUNT(*) AS total FROM orders WHERE COALESCE(is_test,0)=0").first(),
          env.DB.prepare("SELECT COALESCE(SUM(p.amount_xaf),0) AS total FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.status='confirmed' AND COALESCE(o.is_test,0)=0").first(),
          env.DB.prepare("SELECT COUNT(*) AS total FROM (SELECT customer_id FROM orders WHERE payment_status='confirmed' AND COALESCE(is_test,0)=0 GROUP BY customer_id HAVING COUNT(*)>=2)").first(),
          env.DB.prepare("SELECT COUNT(*) AS total FROM subscriptions s JOIN orders o ON o.id=s.order_id WHERE COALESCE(o.is_test,0)=0 AND date(s.expiration_date)>=date('now')").first(),
          env.DB.prepare("SELECT COUNT(*) AS total FROM orders WHERE COALESCE(is_test,0)=0 AND COALESCE(is_renewal,0)=1").first(),
          env.DB.prepare("SELECT COALESCE(AVG(total_xaf),0) AS total FROM orders WHERE payment_status='confirmed' AND COALESCE(is_test,0)=0").first(),
          env.DB.prepare("SELECT substr(visited_at,1,7) AS month,COUNT(*) AS visits,COUNT(DISTINCT visitor_id) AS visitors FROM site_visits GROUP BY substr(visited_at,1,7) ORDER BY month DESC LIMIT 12").all(),
          env.DB.prepare("SELECT substr(registered_at,1,7) AS month,COUNT(*) AS total FROM client_registration_events WHERE COALESCE(is_test,0)=0 GROUP BY substr(registered_at,1,7) ORDER BY month DESC LIMIT 12").all(),
          env.DB.prepare("SELECT substr(p.paid_at,1,7) AS month,COUNT(*) AS payments,COALESCE(SUM(p.amount_xaf),0) AS revenue FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.status='confirmed' AND COALESCE(o.is_test,0)=0 GROUP BY substr(p.paid_at,1,7) ORDER BY month DESC LIMIT 12").all()
        ]);
        const visitors=Number(audience?.visitors||0),buyersCount=Number(buyers?.total||0);
        return json({success:true,summary:{visits:Number(audience?.visits||0),visitors,registrations:Number(registrations?.total||0),buyers:buyersCount,orders:Number(orders?.total||0),revenue:Number(revenue?.total||0),repeatBuyers:Number(repeatBuyers?.total||0),activeSubscriptions:Number(activeSubs?.total||0),renewals:Number(renewals?.total||0),averageBasket:Number(averageBasket?.total||0),conversion:visitors?Number((buyersCount/visitors*100).toFixed(1)):0},monthlyAudience:monthlyAudience.results||[],monthlyRegistrations:monthlyRegistrations.results||[],monthlySales:monthlySales.results||[]});
      }catch{return json({error:"Impossible de charger les statistiques."},500);}
    }

    if (url.pathname === "/api/admin/customers/approve-registration" && request.method === "POST") {
      const session=await getSessionPayload(request,env.ADMIN_SESSION_SECRET||"");
      if(!session||session.role!=="owner")return json({error:"Seul le propriétaire peut autoriser une inscription."},403);
      try{
        const body=await request.json(),customerId=String(body.customerId||"");
        if(!customerId)return json({error:"Client invalide."},400);
        await ensureClientAuthTables(env);
        const customer=await env.DB.prepare("SELECT id FROM customers WHERE id=?").bind(customerId).first();
        if(!customer)return json({error:"Client introuvable."},404);
        const account=await env.DB.prepare("SELECT customer_id FROM client_auth WHERE customer_id=?").bind(customerId).first();
        if(account)return json({error:"Ce client possède déjà un compte."},409);
        await env.DB.prepare("INSERT INTO client_registration_approvals (customer_id,expires_at) VALUES (?,?) ON CONFLICT(customer_id) DO UPDATE SET expires_at=excluded.expires_at").bind(customerId,Date.now()+7*24*60*60*1000).run();
        return json({success:true,message:"Inscription autorisée pendant 7 jours."});
      }catch{return json({error:"Impossible d'autoriser cette inscription."},500);}
    }

    if (url.pathname === "/api/admin/customers/test-mode" && request.method === "POST") {
      const session=await getSessionPayload(request,env.ADMIN_SESSION_SECRET||"");
      if(!session||session.role!=="owner")return json({error:"Seul le propriétaire peut modifier le mode test."},403);
      try{
        const body=await request.json(),customerId=String(body.customerId||""),enabled=body.enabled===true;
        if(!customerId)return json({error:"Client invalide."},400);
        await ensureClientAuthTables(env);
        const result=await env.DB.prepare("UPDATE client_auth SET is_test=?,updated_at=CURRENT_TIMESTAMP WHERE customer_id=?").bind(enabled?1:0,customerId).run();
        if(!result.meta?.changes)return json({error:"Ce client n'a pas encore de compte client."},404);
        await env.DB.prepare("UPDATE client_registration_events SET is_test=? WHERE customer_id=?").bind(enabled?1:0,customerId).run();
        return json({success:true,isTest:enabled});
      }catch{return json({error:"Impossible de modifier le mode test."},500);}
    }

    // Historique des paiements
    if (url.pathname === "/api/admin/payments" && request.method === "GET") {
      if (!(await requireAdmin(request, env))) return json({ error: "Accès non autorisé." }, 401);
      try {
        await ensureOrdersTable(env);
        const result = await env.DB.prepare(`
          SELECT payments.id, payments.order_id, payments.customer_id, payments.amount_xaf,
            payments.method, payments.reference, payments.status, payments.paid_at,
            customers.first_name, customers.last_name, customers.whatsapp,
            COALESCE(orders.is_test,0) AS is_test
          FROM payments LEFT JOIN customers ON customers.id = payments.customer_id
          LEFT JOIN orders ON orders.id=payments.order_id
          ORDER BY payments.paid_at DESC, payments.created_at DESC
        `).all();
        return json({ success: true, payments: (result.results || []).map(row => ({
          id: row.id, orderId: row.order_id, customerId: row.customer_id,
          amount: Number(row.amount_xaf || 0), method: row.method, reference: row.reference,
          status: row.status, paidAt: row.paid_at, firstName: row.first_name || "",
          lastName: row.last_name || "", whatsapp: row.whatsapp || "", isTest:Number(row.is_test||0)===1
        })) });
      } catch (error) { return json({ error: "Impossible de récupérer les paiements." }, 500); }
    }

    // Gestion financière (administrateur uniquement)
    if (url.pathname === "/api/admin/finance" && request.method === "GET") {
      if (!(await requireAdmin(request, env))) return json({ error: "Accès non autorisé." }, 401);
      try {
        await ensureOrdersTable(env);
        await ensureFinanceTable(env);
        await ensureCustomerPaymentTables(env);
        const revenueRow = await env.DB.prepare(`
          SELECT COALESCE(SUM(payments.amount_xaf), 0) AS total
          FROM payments JOIN orders ON orders.id=payments.order_id
          WHERE payments.status='confirmed' AND COALESCE(orders.is_test,0)=0
        `).first();
        const costs = await env.DB.prepare(`
          SELECT type, COALESCE(SUM(amount_xaf), 0) AS total FROM finance_entries GROUP BY type
        `).all();
        const entries = await env.DB.prepare(`
          SELECT id, type, category, vendor, description, amount_xaf, entry_date, created_at
          FROM finance_entries ORDER BY entry_date DESC, created_at DESC
        `).all();
        const supplierCosts = Number((costs.results || []).find(x => x.type === "supplier")?.total || 0);
        const operatingExpenses = Number((costs.results || []).find(x => x.type === "expense")?.total || 0);
        const revenue = Number(revenueRow?.total || 0);
        return json({ success: true, summary: {
          revenue, supplierCosts, operatingExpenses,
          totalCosts: supplierCosts + operatingExpenses,
          profit: revenue - supplierCosts - operatingExpenses
        }, entries: (entries.results || []).map(row => ({
          id: row.id, type: row.type, category: row.category, vendor: row.vendor,
          description: row.description, amount: Number(row.amount_xaf),
          date: row.entry_date, createdAt: row.created_at
        })) });
      } catch (error) {
        return json({ error: "Impossible de récupérer les données financières." }, 500);
      }
    }

    if (url.pathname === "/api/admin/finance/entries" && request.method === "POST") {
      if (!(await requireAdmin(request, env))) return json({ error: "Accès non autorisé." }, 401);
      try {
        await ensureFinanceTable(env);
        const body = await request.json();
        const type = String(body.type || ""), category = String(body.category || "").trim();
        const vendor = String(body.vendor || "").trim(), description = String(body.description || "").trim();
        const amount = Number(body.amount), date = String(body.date || "");
        if (!["supplier", "expense"].includes(type) || !category || !description ||
            !Number.isSafeInteger(amount) || amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
            (type === "supplier" && !vendor)) {
          return json({ error: "Vérifie les champs et le montant saisi." }, 400);
        }
        await env.DB.prepare(`
          INSERT INTO finance_entries (id, type, category, vendor, description, amount_xaf, entry_date)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).bind(crypto.randomUUID(), type, category, vendor, description, amount, date).run();
        return json({ success: true, message: "Opération enregistrée." }, 201);
      } catch (error) {
        return json({ error: "Impossible d'enregistrer cette opération." }, 500);
      }
    }

    if (url.pathname === "/api/admin/finance/entries" && request.method === "DELETE") {
      if (!(await requireAdmin(request, env))) return json({ error: "Accès non autorisé." }, 401);
      try {
        await ensureFinanceTable(env);
        const body = await request.json(), id = String(body.id || "").trim();
        if (!id) return json({ error: "Identifiant manquant." }, 400);
        const result = await env.DB.prepare("DELETE FROM finance_entries WHERE id = ?").bind(id).run();
        if (!result.meta?.changes) return json({ error: "Opération introuvable." }, 404);
        return json({ success: true });
      } catch (error) {
        return json({ error: "Impossible de supprimer cette opération." }, 500);
      }
    }

    // Vérification de santé du serveur
    if (url.pathname === "/api/health" && request.method === "GET") {
      return json({ status: "ok" });
    }

    // Portes d'entrée unifiées de STREAM242 : même application, espaces selon le rôle.
    if (request.method === "GET" && !url.searchParams.has("__stream242_asset")) {
      if (url.pathname === "/connexion" || url.pathname === "/connexion/") {
        const assetUrl = new URL(request.url);
        assetUrl.pathname = "/client.html";
        return env.ASSETS.fetch(new Request(assetUrl.toString(), request));
      }
      if (url.pathname === "/administration" || url.pathname === "/administration/") {
        const assetUrl = new URL(request.url);
        assetUrl.pathname = "/admin.html";
        return env.ASSETS.fetch(new Request(assetUrl.toString(), request));
      }
    }

    // Affichage des fichiers du site
    return env.ASSETS.fetch(request);
  }
};

