import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startLogin } from "../src/server.js";

test("GET /healthz reports PostgreSQL availability and recovery", async (t) => {
  const bin = process.env.POSTGRES_BIN ?? execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
  const root = await mkdtemp(join(tmpdir(), "login-pg-"));
  const data = join(root, "data");
  const databasePort = 5432;
  const run = (command: string, args: string[]) =>
    execFileSync(join(bin, command), args, { stdio: "pipe", timeout: 20_000 });

  const stop = () => run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
  let running = false;
  t.after(async () => {
    if (running) stop();
    await rm(root, { recursive: true, force: true });
  });

  const start = () => {
    run("pg_ctl", ["-D", data, "-l", join(root, "postgres.log"), "-w", "start"]);
    running = true;
  };
  run("initdb", ["-D", data, "-U", "login_test", "-A", "trust", "--no-locale", "--no-sync"]);
  // The private socket directory isolates the fixture from any host PostgreSQL.
  await writeFile(join(data, "postgresql.auto.conf"), [
    "listen_addresses = ''",
    `port = ${databasePort}`,
    `unix_socket_directories = '${root.replaceAll("'", "''")}'`,
    "",
  ].join("\n"));

  start();

  const login = startLogin(0, { host: root, port: databasePort, user: "login_test", database: "postgres" });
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
  running = false;
  await checkHealth(503, { status: "unavailable" });

  start();
  await checkHealth(200, { status: "ok" });
});
