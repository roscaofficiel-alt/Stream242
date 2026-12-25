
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

  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS order_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL,
      action TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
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

async function createSession(secret) {
  const payload = {
    sub: "admin",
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

async function requireAdmin(request, env) {
  return verifySession(request, env.ADMIN_SESSION_SECRET || "");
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

    // Création d'une commande client
    if (url.pathname === "/api/orders" && request.method === "POST") {
      try {
        const body = await request.json();

        const firstName = String(body.firstName || "").trim();
        const lastName = String(body.lastName || "").trim();
        const whatsapp = String(body.whatsapp || "").trim();
        const items = body.items;

        if (
          !firstName ||
          !lastName ||
          !whatsapp ||
          !Array.isArray(items) ||
          items.length === 0
        ) {
          return json(
            { error: "Informations de commande incomplètes." },
            400
          );
        }

        await ensureOrdersTable(env);

        const id = crypto.randomUUID();

        const total = Math.max(
          0,
          Number.isFinite(Number(body.total)) ? Number(body.total) : 0
        );

        await env.DB.prepare(`
          INSERT INTO orders
          (id, first_name, last_name, whatsapp, items_json, total_xaf)
          VALUES (?, ?, ?, ?, ?, ?)
        `).bind(
          id,
          firstName,
          lastName,
          whatsapp,
          JSON.stringify(items),
          total
        ).run();

        return json({
          success: true,
          orderId: id,
          message: "Commande enregistrée."
        }, 201);

      } catch (error) {
        return json(
          { error: "Impossible d'enregistrer la commande." },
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

        if (!validUsername || !validPassword) {
          return json(
            { error: "Identifiant ou mot de passe incorrect." },
            401
          );
        }

        const token = await createSession(env.ADMIN_SESSION_SECRET);

        return json(
          { success: true, message: "Connexion réussie." },
          200,
          {
            "Set-Cookie":
              `stream242_admin=${token}; HttpOnly; Secure; SameSite=Strict; Path=/api/admin; Max-Age=86400`
          }
        );

      } catch (error) {
        return json(
          { error: "Impossible de se connecter." },
          500
        );
      }
    }

    // Vérification de session
    if (url.pathname === "/api/admin/session" && request.method === "GET") {
      const authenticated = await requireAdmin(request, env);
      return json({ authenticated });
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

        if (!orderId || !["confirm_payment", "activate"].includes(action)) {
          return json({ error: "Action ou commande invalide." }, 400);
        }

        const order = await env.DB.prepare(`
          SELECT id, payment_status, activation_status
          FROM orders
          WHERE id = ?
        `).bind(orderId).first();

        if (!order) {
          return json({ error: "Commande introuvable." }, 404);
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
              UPDATE orders
              SET payment_status = 'confirmed',
                  status = 'paid'
              WHERE id = ?
                AND payment_status = 'pending'
            `).bind(orderId),

            env.DB.prepare(`
              INSERT INTO order_history (order_id, action)
              VALUES (?, ?)
            `).bind(orderId, "Paiement confirmé")
          ]);

          return json({
            success: true,
            message: "Paiement confirmé."
          });
        }

        if (action === "activate") {
          if (order.payment_status !== "confirmed") {
            return json({
              error: "Le paiement doit être confirmé avant l'activation."
            }, 409);
          }

          if (order.activation_status === "activated") {
            return json({
              error: "Cette commande est déjà activée."
            }, 409);
          }

          await env.DB.batch([
            env.DB.prepare(`
              UPDATE orders
              SET activation_status = 'activated',
                  status = 'active'
              WHERE id = ?
                AND payment_status = 'confirmed'
                AND activation_status = 'pending'
            `).bind(orderId),

            env.DB.prepare(`
              INSERT INTO order_history (order_id, action)
              VALUES (?, ?)
            `).bind(orderId, "Abonnement activé")
          ]);

          return json({
            success: true,
            message: "Abonnement activé."
          });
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

        // Conversion created_at vers createdAt pour l'interface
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

    // Consultation des commandes administrateur
    if (url.pathname === "/api/admin/orders" && request.method === "GET") {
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
            created_at
          FROM orders
          ORDER BY created_at DESC
          LIMIT 100
        `).all();

        const orders = (result.results || []).map(order => {
          let items = [];

          try {
            items = JSON.parse(order.items_json || "[]");
          } catch {
            items = [];
          }

          return {
            id: order.id,
            firstName: order.first_name,
            lastName: order.last_name,
            whatsapp: order.whatsapp,
            items,
            total: order.total_xaf,
            status: order.status,
            paymentStatus: order.payment_status || "pending",
            activationStatus: order.activation_status || "pending",
            createdAt: order.created_at
          };
        });

        return json({ success: true, orders });

      } catch (error) {
        return json(
          { error: "Impossible de récupérer les commandes." },
          500
        );
      }
    }

    // Vérification du Worker
    if (url.pathname === "/api/health") {
      return json({ status: "ok" });
    }

    return env.ASSETS.fetch(request);
  }
};
