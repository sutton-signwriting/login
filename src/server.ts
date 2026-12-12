import { EmailChangeNotices } from "./accounts/email-change-notices.js";
import express from "express";
import { Profiles } from "./accounts/profiles.js";
import { Accounts } from "./accounts/accounts.js";
import { sendTransactionalMail, type SendMail } from "./accounts/mail.js";
import { Places } from "./places/reference.js";
import { createPages } from "./web/pages.js";
import { Pool, type PoolConfig } from "pg";

type AccountOptions = { origin?: string; sendMail?: SendMail; now?: () => Date };

export function startLogin(port: number, database: PoolConfig = {}, options: AccountOptions = {}) {
  const origin = options.origin ?? process.env.LOGIN_ORIGIN;
  if (origin && (new URL(origin).origin !== origin || new URL(origin).protocol !== "https:")) {
    throw new Error("LOGIN_ORIGIN must be an HTTPS origin.");
  }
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

  const sendMail = options.sendMail ?? sendTransactionalMail;
  const notices = new EmailChangeNotices(pool, sendMail);
  app.use(createPages(new Places(pool), new Accounts(pool, options.now ?? (() => new Date())),
    new Profiles(pool), origin, sendMail, notices));

  const server = app.listen(port, "127.0.0.1");
  const retryNotices = setInterval(() => {
    void notices.deliver().catch(() => console.error("Email change notification queue unavailable."));
  }, 10_000).unref();
  server.once("close", () => {
    clearInterval(retryNotices);
    void pool.end();
  });
  return server;
}
