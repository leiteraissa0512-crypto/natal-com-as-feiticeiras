const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

const PORT = Number(process.env.PORT || 3000);
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  console.error("A variável DATABASE_URL não foi configurada.");
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

const prizes = [
  ["Vale 24 horas no QG", 1],
  ["Ganhe uma capa exclusiva", 8],
  ["Escolha o próximo evento da nossa união", 3],
  ["Escolha um trote para as Feiticeiras", 4],
  ["Um pedido especial às ADMs", 3],
  ["Vale 2 horas no QG", 5],
  ["Vale 3 horas no QG", 5],
  ["Interativo da sua tropa junto com a Elara na foto de perfil", 1],
  ["Seja frente das Feiticeiras por 24 horas", 1],
  ["Vale 1 pôster para sua tropa", 3],
  ["Vale 1 capa personalizada para sua tropa", 5],
  ["Vale divulgação exclusiva para sua tropa", 3],
  ["Vale participação VIP em um evento exclusivo das Feiticeiras", 3],
  ["Vale organização de um evento especial para sua tropa, com apoio das Feiticeiras", 3]
];


async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS feiticeiras_prize_inventory (
      id BIGSERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      total INTEGER NOT NULL CHECK (total >= 0),
      remaining INTEGER NOT NULL CHECK (remaining >= 0 AND remaining <= total)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS feiticeiras_draw_results (
      id BIGSERIAL PRIMARY KEY,
      device_id UUID NOT NULL UNIQUE,
      prize_name TEXT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  for (const [name, count] of prizes) {
    await pool.query(
      `INSERT INTO feiticeiras_prize_inventory (name, total, remaining)
       VALUES ($1, $2, $2)
       ON CONFLICT (name) DO NOTHING`,
      [name, count]
    );
  }
  const total = await pool.query(
    "SELECT COALESCE(SUM(total),0)::int AS total FROM feiticeiras_prize_inventory"
  );
  if (total.rows[0].total !== 48) {
    throw new Error("O inventário no banco não totaliza 48 prêmios. Não foi alterado automaticamente.");
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(payload));
}

async function readJson(req) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4096) throw new Error("Corpo da requisição muito grande.");
  }
  return JSON.parse(body || "{}");
}

async function draw(deviceId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serializa todas as tentativas de sorteio para impedir duas pessoas
    // de receberem a mesma última unidade do estoque.
    await client.query("SELECT pg_advisory_xact_lock($1)", [20261210]);

    const existing = await client.query(
      "SELECT prize_name FROM feiticeiras_draw_results WHERE device_id = $1",
      [deviceId]
    );
    if (existing.rowCount) {
      await client.query("COMMIT");
      return { prize: existing.rows[0].prize_name, repeated: true };
    }

    const available = await client.query(
  `WITH totals AS MATERIALIZED (
     SELECT SUM(remaining)::double precision AS total
     FROM feiticeiras_prize_inventory
     WHERE remaining > 0
   ),
   target AS MATERIALIZED (
     SELECT random() * total AS value
     FROM totals
   ),
   weighted AS (
     SELECT id, name,
            SUM(remaining) OVER (ORDER BY id) AS cumulative
     FROM feiticeiras_prize_inventory
     WHERE remaining > 0
   )
   SELECT weighted.id, weighted.name
   FROM weighted
   CROSS JOIN target
   WHERE weighted.cumulative > target.value
   ORDER BY weighted.cumulative
   LIMIT 1`
);

    let prizeName = null;
    if (available.rowCount) {
      const chosen = available.rows[0];
      prizeName = chosen.name;
      await client.query(
        "UPDATE feiticeiras_prize_inventory SET remaining = remaining - 1 WHERE id = $1",
        [chosen.id]
      );
    }

    await client.query(
      "INSERT INTO feiticeiras_draw_results (device_id, prize_name) VALUES ($1, $2)",
      [deviceId, prizeName]
    );
    await client.query("COMMIT");
    return { prize: prizeName, repeated: false };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/api/health") {
    try {
      await pool.query("SELECT 1");
      return sendJson(res, 200, { ok: true });
    } catch {
      return sendJson(res, 503, { ok: false });
    }
  }

  if (req.method === "POST" && url.pathname === "/api/draw") {
    try {
      const body = await readJson(req);
      const deviceId = String(body.deviceId || "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId)) {
        return sendJson(res, 400, { error: "Identificador inválido. Atualize a página e tente novamente." });
      }
      const result = await draw(deviceId);
      return sendJson(res, 200, result);
    } catch (error) {
      console.error("Erro no sorteio:", error);
      return sendJson(res, 500, { error: "Não conseguimos registrar seu presente agora. Tente novamente em instantes." });
    }
  }

  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache"
    });
    return fs.createReadStream(path.join(__dirname, "index.html")).pipe(res);
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Página não encontrada.");
});

initializeDatabase()
  .then(() => {
    server.listen(PORT, "0.0.0.0", () => {
      console.log(`Site iniciado na porta ${PORT}.`);
    });
  })
  .catch(error => {
    console.error("Falha ao preparar o banco de dados:", error);
    process.exit(1);
  });

process.on("SIGTERM", async () => {
  server.close();
  await pool.end();
  process.exit(0);
});
