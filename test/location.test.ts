import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { Pool } from "pg";
import { Places } from "../src/places/reference.js";
import { startLogin } from "../src/server.js";
import { testPostgres } from "./support/postgres.js";

test("the importer checks both source digests and subdivision parents before exposing choices", async (t) => {
  const { config } = await testPostgres(t);
  const sources = await mkdtemp(join(tmpdir(), "login-iso-"));
  t.after(() => rm(sources, { recursive: true, force: true }));
  const countries = JSON.stringify({ "3166-1": [
    { alpha_2: "BR", name: "Fixture Brazil" },
    { alpha_2: "US", name: "Fixture United States" },
    { alpha_2: "AQ", name: "Fixture Antarctica" },
  ] });
  const subdivisions = JSON.stringify({ "3166-2": [
    { code: "BR-SP", name: "Fixture São Paulo" },
    { code: "US-CA", name: "Fixture California" },
  ] });
  const digest = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
  const writeSources = async (divisions = subdivisions) => {
    await Promise.all([
      writeFile(join(sources, "iso_3166-1.json"), countries),
      writeFile(join(sources, "iso_3166-2.json"), divisions),
      writeFile(join(sources, "place-sources.json"), JSON.stringify({
        version: "fixture",
        sha256: { "iso_3166-1.json": digest(countries), "iso_3166-2.json": digest(divisions) },
      })),
    ]);
  };
  const runImport = () => spawnSync(process.execPath, ["dist/src/import-places.js", sources], {
    encoding: "utf8",
    env: {
      ...process.env, DATABASE_URL: "", PGHOST: config.host, PGPORT: String(config.port),
      PGUSER: config.user, PGDATABASE: config.database,
    },
    timeout: 10_000,
  });

  await writeSources();
  for (const [file, bytes] of [["iso_3166-1.json", countries], ["iso_3166-2.json", subdivisions]]) {
    await writeFile(join(sources, file), bytes + "\n");
    const rejected = runImport();
    assert.equal(rejected.status, 1, rejected.stderr);
    assert.ok(rejected.stderr.includes(`Checksum mismatch for ${file}`), rejected.stderr);
    await writeFile(join(sources, file), bytes);
  }

  await writeSources(subdivisions.replace("BR-SP", "BR-ABCD"));
  const invalidCode = runImport();
  assert.equal(invalidCode.status, 1, invalidCode.stderr);
  assert.match(invalidCode.stderr, /Invalid or duplicate geographic record/);

  await writeSources(subdivisions.replace("BR-SP", "ZZ-SP"));
  const orphan = runImport();
  assert.equal(orphan.status, 1, orphan.stderr);
  assert.match(orphan.stderr, /Unknown country for subdivision ZZ-SP/);

  await writeSources();
  const imported = runImport();
  assert.equal(imported.status, 0, imported.stderr);
  const repeated = runImport();
  assert.equal(repeated.status, 0, repeated.stderr);

  await t.test("other Login services can validate a location against the same references", async () => {
    const pool = new Pool(config);
    try {
      const places = new Places(pool);
      assert.deepEqual(await places.validate("US", "US-CA"), { valid: true, country: "US", region: "US-CA" });
      assert.deepEqual(await places.validate("AQ", undefined), { valid: true, country: "AQ" });
      assert.equal((await places.validate("BR", "US-CA")).valid, false);
    } finally {
      await pool.end();
    }
  });

  await using server = startLogin(0, config);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/pt-BR/location`;
  const brazil = await fetch(url + "?country=BR");
  assert.equal(brazil.status, 200);
  const page = await brazil.text();
  assert.match(page, /Fixture São Paulo/);
  assert.doesNotMatch(page, /Fixture California/);
  const unitedStates = await fetch(url + "?country=US");
  assert.match(await unitedStates.text(), /Fixture California/);

  const browser = await chromium.launch();
  try {
    await t.test("the picker works with browser scripts disabled", async () => {
      const browserContext = await browser.newContext({ javaScriptEnabled: false });
      try {
        const page = await browserContext.newPage();
        await page.goto(url);
        const country = page.getByLabel("País", { exact: true });
        assert.equal(await country.inputValue(), "");
        await page.getByRole("link", { name: "Brasil" }).click();
        assert.equal(await country.inputValue(), "BR");
        await page.getByLabel("Subdivisão").selectOption("BR-SP");
        await page.getByRole("button", { name: "Confirmar local" }).click();
        assert.match(await page.getByRole("status").innerText(), /BR-SP/);

        await page.getByRole("link", { name: "Alterar país" }).click();
        assert.equal(await page.getByRole("button", { name: "Confirmar local" }).count(), 0);
        await country.selectOption("US");
        await page.getByRole("button", { name: "Usar este país" }).click();
        assert.deepEqual(await page.getByLabel("Subdivisão").locator("option").evaluateAll(
          (options) => options.map((option) => option.getAttribute("value")),
        ), ["", "US-CA"]);

        await page.getByRole("link", { name: "Alterar país" }).click();
        assert.equal(await page.getByRole("button", { name: "Confirmar local" }).count(), 0);
        await country.selectOption("AQ");
        await page.getByRole("button", { name: "Usar este país" }).click();
        await page.getByText("Este país não tem subdivisões na lista.").waitFor();
        assert.equal(await page.getByLabel("Subdivisão").count(), 0);
        await page.getByRole("button", { name: "Confirmar local" }).click();
        assert.match(await page.getByRole("status").innerText(), /AQ/);

        await page.getByRole("link", { name: "Alterar país" }).click();
        assert.equal(await page.getByRole("button", { name: "Confirmar local" }).count(), 0);
        await country.selectOption("");
        await page.getByRole("button", { name: "Usar este país" }).click();
        await page.getByRole("button", { name: "Confirmar local" }).click();
        assert.equal(await page.getByRole("status").innerText(), "Local confirmado.");
      } finally {
        await browserContext.close();
      }
    });

    await t.test("JavaScript updates choices in place and clears the old subdivision", async () => {
      const page = await browser.newPage();
      try {
        await page.goto(url + "?country=BR");
        const country = page.getByLabel("País", { exact: true });
        const region = page.getByLabel("Subdivisão");
        await region.selectOption("BR-SP");
        await country.selectOption("US");
        await region.getByRole("option", { name: "Fixture California" }).waitFor({
          state: "attached", timeout: 3_000,
        });
        assert.equal(await region.inputValue(), "");
        assert.equal(page.url(), url + "?country=BR");
        assert.equal(await region.getByRole("option", { name: "Fixture São Paulo" }).count(), 0);
        await region.selectOption("US-CA");
        await page.getByRole("button", { name: "Confirmar local" }).click();
        assert.match(await page.getByRole("status").innerText(), /US-CA/);
      } finally {
        await page.close();
      }
    });
  } finally {
    await browser.close();
  }

  await t.test("the server rejects invalid country, subdivision and parent combinations", async () => {
    const initial = await fetch(url + "?country=BR");
    const csrf = (await initial.text()).match(/name="csrf" value="([a-f0-9]+)"/)?.[1];
    const cookie = initial.headers.get("set-cookie")?.split(";")[0];
    assert.ok(csrf && cookie);
    for (const fields of [
      [["country", "ZZ"]],
      [["country", "br"]],
      [["country", "BR"], ["country", "US"]],
      [["country", "BR"], ["region", "US-CA"]],
      [["country", "BR"], ["region", "BR-XXX"]],
      [["country", "BR"], ["region", "BR-SP"], ["region", "BR-SP"]],
      [["country", "AQ"], ["region", "BR-SP"]],
      [["country", ""], ["region", "BR-SP"]],
    ]) {
      const response: Response = await fetch(url, {
        method: "POST", headers: { cookie }, body: new URLSearchParams([["csrf", csrf], ...fields]),
      });
      assert.equal(response.status, 422, JSON.stringify(fields));
      assert.match(await response.text(), /role="alert"/);
    }
    assert.equal((await fetch(url + "?country=ZZ")).status, 422);
    const missingToken = await fetch(url, {
      method: "POST", headers: { cookie }, body: new URLSearchParams({ country: "BR" }),
    });
    assert.equal(missingToken.status, 403);

    const oversized = await fetch(url, {
      method: "POST", headers: { cookie },
      body: new URLSearchParams({ csrf, country: "B".repeat(5_000) }),
    });
    assert.equal(oversized.status, 413);
    assert.match(await oversized.text(), /O envio da seleção de local é muito grande/);
  });
});
