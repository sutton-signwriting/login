import { postgresClients } from "../../src/postgres-clients.js";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

export async function testPostgres(t: TestContext) {
  const bin = process.env.POSTGRES_BIN ?? execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
  const root = await mkdtemp(join(tmpdir(), "login-pg-"));
  const data = join(root, "data");
  const databasePort = 5432;
  const run = (command: string, args: string[]) =>
    execFileSync(join(bin, command), args, { stdio: "pipe", timeout: 20_000 });

  const stop = () => {
    run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
    running = false;
  };
  const clients = postgresClients();
  let running = false;
  t.after(async () => {
    await clients.disconnected();
    if (running) stop();
    await rm(root, { recursive: true, force: true });
  });

  const start = () => {
    run("pg_ctl", ["-D", data, "-l", join(root, "postgres.log"), "-w", "start"]);
    running = true;
  };
  run("initdb", ["-D", data, "-U", "login_test", "-A", "trust", "--no-locale", "--encoding=UTF8", "--no-sync"]);
  // The private socket directory isolates the fixture from any host PostgreSQL.
  await writeFile(join(data, "postgresql.auto.conf"), [
    "listen_addresses = ''",
    `port = ${databasePort}`,
    `unix_socket_directories = '${root.replaceAll("'", "''")}'`,
    "",
  ].join("\n"));

  start();

  const config = { host: root, port: databasePort, user: "login_test", database: "postgres", onConnect: clients.connected };
  const psql = (args: string[]) => run("psql", ["-X", "-v", "ON_ERROR_STOP=1",
    "-h", config.host, "-p", String(config.port), "-U", config.user, "-d", config.database, ...args]);
  return { config, start, stop, psql };
}

export function importTestPlaces(config: Awaited<ReturnType<typeof testPostgres>>["config"]) {
  execFileSync(process.execPath, ["dist/src/import-places.js"], {
    env: { ...process.env, DATABASE_URL: "", PGHOST: config.host, PGUSER: config.user,
      PGPORT: String(config.port), PGDATABASE: config.database },
  });
}
