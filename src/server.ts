import express from "express";
import { Places } from "./places/reference.js";
import { createPages } from "./web/pages.js";
import { Pool, type PoolConfig } from "pg";

export function startLogin(port: number, database: PoolConfig = {}) {
  const pool = new Pool({
    ...database,
    connectionTimeoutMillis: 2_000,
    query_timeout: 2_000,
  });
  // PostgreSQL can disconnect an idle client during an outage. The pool removes it.
  pool.on("error", () => {
    console.error("An idle PostgreSQL connection failed.");
  });

  const app = express();
  app.set("trust proxy", "127.0.0.1");
  app.get("/healthz", async (_request, response) => {
    response.set("Cache-Control", "no-store");
    try {
      await pool.query("SELECT 1");
    } catch {
      response.status(503).json({ status: "unavailable" });
      return;
    }

    response.json({ status: "ok" });
  });

  app.use(createPages(new Places(pool)));

  const server = app.listen(port, "127.0.0.1");
  server.once("close", () => {
    void pool.end();
  });
  return server;
}
