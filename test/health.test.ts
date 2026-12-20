import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { test } from "node:test";
import { Pool } from "pg";
import { startLogin } from "../src/server.js";
import { testPostgres } from "./support/postgres.js";

test("GET /healthz reports PostgreSQL availability and recovery", async (t) => {
  const { config, start, stop } = await testPostgres(t);
  await using login = startLogin(0, config);
  await once(login, "listening");
  const address = login.address();
  assert.ok(address && typeof address !== "string");
  assert.equal(address.address, "127.0.0.1");
  const url = `http://127.0.0.1:${address.port}/healthz`;

  const checkHealth = async (status: number, body: object) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(6_000) });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), body);
  };

  await checkHealth(200, { status: "ok" });

  stop();
  await checkHealth(503, { status: "unavailable" });

  start();
  await checkHealth(200, { status: "ok" });
});

test("Login disposal finishes startup inspection cleanup and disconnects PostgreSQL", async (t) => {
  const { config, psql } = await testPostgres(t);
  psql(["-c", `
    CREATE TABLE cleanup_log (finished boolean);
    CREATE FUNCTION expire_partner_inspections() RETURNS void LANGUAGE sql AS
      'INSERT INTO cleanup_log VALUES (true)';
  `]);
  let disconnected = false;
  const login = startLogin(0, {
    ...config,
    onConnect(client) {
      client.once("end", () => { disconnected = true; });
    },
  });
  await once(login, "listening");
  await login[Symbol.asyncDispose]();

  assert.equal(psql(["-Atc", "SELECT finished FROM cleanup_log"]).toString().trim(), "t");
  assert.ok(disconnected);
});

test("test PostgreSQL stays available until a helper pool disconnects", async t => {
  const { config, psql } = await testPostgres(t);
  const pool = new Pool(config);
  const client = await pool.connect();
  let result: string | undefined;
  client.once("end", () => {
    result = psql(["-Atc", "SELECT 1"]).toString().trim();
  });
  t.after(() => assert.equal(result, "1"));
  client.release();
  await pool.end();
});

test("Login disposal waits for a running email notice retry to record delivery", async t => {
  const { config, psql } = await testPostgres(t);
  psql(["-f", "db/accounts.sql"]);
  psql(["-c", `
    INSERT INTO email_change_notices (recipient, subject, body)
    VALUES ('owner@example.test', 'Change', 'Email changed')
  `]);
  t.mock.timers.enable({ apis: ["setInterval"] });
  const delivery = new EventEmitter();
  const resume = once(delivery, "resume");
  const started = once(delivery, "started", { signal: AbortSignal.timeout(5000) });
  const login = startLogin(0, config, {
    async sendMail() {
      delivery.emit("started");
      await resume;
    },
  });
  try {
    await once(login, "listening");
    t.mock.timers.tick(10_000);
    await started;
  } finally {
    const closed = once(login, "close");
    const disposing = login[Symbol.asyncDispose]();
    await closed;
    delivery.emit("resume");
    await disposing;
  }
  assert.equal(psql(["-Atc", "SELECT count(*) FROM email_change_notices"]).toString().trim(), "0");
});
