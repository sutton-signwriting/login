import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Pool } from "pg";
import { startLogin } from "../src/server.js";
import { importTestPlaces, testPostgres } from "./support/postgres.js";

test("partners can resend and correct daily Activity Telemetry through Login", async (t) => {
  const { config } = await testPostgres(t);
  importTestPlaces(config);
  const pool = new Pool(config);
  await using _database = { [Symbol.asyncDispose]: () => pool.end() };
  await pool.query(await readFile("db/activity-telemetry.sql", "utf8"));
  await pool.query(`
    CREATE ROLE login_web LOGIN;
    GRANT SELECT ON place_countries, place_subdivisions TO login_web;
    GRANT SELECT, INSERT, UPDATE (count) ON activity_telemetry TO login_web;
  `);

  const directory = await mkdtemp(join(tmpdir(), "login-telemetry-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "partners.json");
  const first = { site: "partner.example.test", token: "a".repeat(64), metrics: ["views", "edits"] };
  const second = { site: "other.example.test", token: "b".repeat(64), metrics: ["views"] };
  await writeFile(file, JSON.stringify([first, second].map(({ token, ...partner }) => ({
    ...partner,
    tokenHash: createHash("sha256").update(token).digest("hex"),
  }))), { mode: 0o600 });

  const previous = process.env.LOGIN_TELEMETRY_FILE;
  const start = () => {
    process.env.LOGIN_TELEMETRY_FILE = file;
    try {
      return startLogin(0, { ...config, user: "login_web" });
    } finally {
      if (previous === undefined) delete process.env.LOGIN_TELEMETRY_FILE;
      else process.env.LOGIN_TELEMETRY_FILE = previous;
    }
  };
  await using login = start();
  await once(login, "listening");
  const address = login.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/activity-telemetry`;
  const report = { date: "2024-02-29", geographicCode: "BR", site: first.site, metric: "views", count: 12 };
  function submit(body: object | string, token: string | null = first.token) {
    return fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-Proto": "https",
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(6_000),
    });
  }

  function storedReports() {
    return pool.query(`
      SELECT to_char(reporting_date, 'YYYY-MM-DD') AS date, geographic_code AS "geographicCode",
             site, metric, count::text
      FROM activity_telemetry ORDER BY reporting_date, geographic_code, site, metric
    `).then(result => result.rows);
  }

  await t.test("a correction to zero affects only the matching date, place, site and metric", async () => {
    const otherSite = { ...report, site: second.site, count: 6 };
    const otherMetric = { ...report, metric: "edits", count: 7 };
    const subdivision = { ...report, geographicCode: "BR-SP", count: 8 };
    const nextUtcDay = { ...report, date: "2024-03-01", count: 9 };
    for (const [body, token] of [
      [otherSite, second.token], [otherMetric, first.token], [subdivision, first.token],
      [nextUtcDay, first.token], [report, first.token], [report, first.token],
    ] as const) {
      assert.equal((await submit(body, token)).status, 204);
    }
    const expected = [otherSite, otherMetric, report, subdivision, nextUtcDay];
    assert.deepEqual(await storedReports(), expected.map(row => ({ ...row, count: String(row.count) })));

    for (const count of [15, 0]) {
      assert.equal((await submit({ ...report, count })).status, 204);
      expected[2] = { ...report, count };
      assert.deepEqual(await storedReports(), expected.map(row => ({ ...row, count: String(row.count) })));
    }
  });

  await t.test("integral JSON counts are stored exactly", async () => {
    const largeReport = { ...report, date: "2024-03-02" };
    for (const [literal, expected] of [
      ["9007199254740993", "9007199254740993"],
      ["1e3", "1000"],
      ["42.0", "42"],
    ]) {
      const body = JSON.stringify({ ...largeReport, count: 1 }).replace('"count":1', `"count":${literal}`);
      assert.equal((await submit(body)).status, 204);
      assert.equal((await storedReports()).find(row => row.date === largeReport.date)?.count, expected);
    }
  });

  await t.test("invalid and cross-site reports leave all stored aggregates intact", async () => {
    const before = await storedReports();
    const unauthorized = await submit(report, null);
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get("WWW-Authenticate"), "Bearer");
    assert.equal((await submit(report, "c".repeat(64))).status, 401);
    assert.equal((await submit(report, second.token)).status, 403);
    assert.equal((await submit({ ...report, site: "unregistered.example.test" })).status, 403);
    assert.equal((await submit({ ...report, site: second.site, metric: "edits" }, second.token)).status, 422);
    assert.equal((await submit("{")).status, 400);

    for (const invalid of [
      { date: "2023-02-29" }, { date: "2024-03-01T00:00:00Z" }, { date: "0000-01-01" },
      { geographicCode: "ZZ" }, { geographicCode: "BR-ZZ" }, { geographicCode: "br-sp" },
      { metric: "unknown" }, { metric: "" },
      { count: -1 }, { count: 1.5 }, { count: "12" },
      { count: undefined }, { site: "*" }, { extra: "unexpected" },
    ]) {
      assert.equal((await submit({ ...report, ...invalid })).status, 422, JSON.stringify(invalid));
    }
    const roundedFraction = JSON.stringify({ ...report, count: 1 }).replace('"count":1', '"count":1.00000000000000001');
    assert.equal((await submit(roundedFraction)).status, 422);
    const outOfRange = JSON.stringify({ ...report, count: 1 }).replace('"count":1', '"count":1e1000000');
    assert.equal((await submit(outOfRange)).status, 422);
    assert.deepEqual(await storedReports(), before);
  });
});
