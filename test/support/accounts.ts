import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { readFile } from "node:fs/promises";
import type { TestContext } from "node:test";
import { Pool } from "pg";
import { startLogin } from "../../src/server.js";
import { testPostgres } from "./postgres.js";

export async function accountFixture(t: TestContext, withPlaces = false) {
  const { config } = await testPostgres(t);
  const pool = new Pool(config);
  await pool.query(await readFile("db/accounts.sql", "utf8"));
  if (withPlaces) {
    execFileSync(process.execPath, ["dist/src/import-places.js"], {
      env: { ...process.env, DATABASE_URL: "", PGHOST: config.host, PGUSER: config.user,
        PGPORT: String(config.port), PGDATABASE: config.database },
    });
  }
  const mailbox: { to: string; text: string }[] = [];
  const delivery = new EventEmitter();
  let mailAvailable = true;
  let time = Date.parse("2026-12-12T12:00:00Z");
  const server = startLogin(0, config, {
    origin: "https://login.example.test", now: () => new Date(time),
    sendMail: async (message) => {
      if (!mailAvailable) {
        delivery.emit("unavailable");
        throw new Error("Synthetic mail outage");
      }
      mailbox.push(message);
      delivery.emit("mail");
    },
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const form = await fetch(origin + "/en/signup", { headers: { "X-Forwarded-Proto": "https" } });
  const cookie = form.headers.getSetCookie()[0].split(";")[0];
  const csrf = (await form.text()).match(/name="csrf" value="([^"]+)"/)![1];
  function post(path: string, fields: Record<string, string>, ip = "192.0.2.1", session = "") {
    return fetch(origin + "/en/" + path, {
      method: "POST", headers: { cookie: [cookie, session].filter(Boolean).join("; "), "X-Forwarded-For": ip, "X-Forwarded-Proto": "https" }, redirect: "manual",
      body: new URLSearchParams({ csrf, ...fields }),
    });
  }
  function signup(email: string, password = "test", ip?: string) {
    return post("signup", { email, password, confirmation: password }, ip);
  }
  return {
    pool, mailbox, origin, post, signup, advance(ms: number) { time += ms; },
    setMailAvailable(value: boolean) { mailAvailable = value; },
    nextFailedDelivery() { return once(delivery, "unavailable", { signal: AbortSignal.timeout(5000) }); },
    async waitForMail(count: number) {
      const signal = AbortSignal.timeout(15_000);
      while (mailbox.length < count) await once(delivery, "mail", { signal });
    },
    async [Symbol.asyncDispose]() {
      await server[Symbol.asyncDispose]();
      await pool.end();
    },
  };
}

export function verificationLink(message: { text: string }) {
  return new URL(message.text.match(/https:\/\/\S+/)![0]);
}
