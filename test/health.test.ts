import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { startLogin } from "../src/server.js";
import { testPostgres } from "./support/postgres.js";

test("GET /healthz reports PostgreSQL availability and recovery", async (t) => {
  const { config, start, stop } = await testPostgres(t);
  const login = startLogin(0, config);
  t.after(() => login[Symbol.asyncDispose]());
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
