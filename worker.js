export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/orders" && request.method === "POST") {
      try {
        const body = await request.json();

        const firstName = String(body.firstName || "").trim();
        const lastName = String(body.lastName || "").trim();
        const whatsapp = String(body.whatsapp || "").trim();
        const items = body.items;

        if (!firstName || !lastName || !whatsapp ||
            !Array.isArray(items) || items.length === 0) {
          return Response.json(
            { error: "Informations de commande incomplètes." },
            { status: 400 }
          );
        }

        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS orders (
            id TEXT PRIMARY KEY,
            first_name TEXT NOT NULL,
            last_name TEXT NOT NULL,
            whatsapp TEXT NOT NULL,
            items_json TEXT NOT NULL,
            total_xaf INTEGER DEFAULT 0,
            status TEXT DEFAULT 'pending',
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
          )
        `).run();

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

        return Response.json({
          success: true,
          orderId: id,
          message: "Commande enregistrée."
        }, { status: 201 });

      } catch (error) {
        return Response.json(
          { error: "Impossible d'enregistrer la commande." },
          { status: 500 }
        );
      }
    }

    if (url.pathname === "/api/health") {
      return Response.json({ status: "ok" });
    }

    return env.ASSETS.fetch(request);
  }
};
