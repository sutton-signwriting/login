import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { chromium } from "playwright";
import { Pool } from "pg";
import { startLogin } from "../src/server.js";
import { importTestPlaces, testPostgres } from "./support/postgres.js";

test("visitors browse public Activity Telemetry shades", async (t) => {
  const { config } = await testPostgres(t);
  importTestPlaces(config);
  const pool = new Pool(config);
  await using _database = { [Symbol.asyncDispose]: () => pool.end() };
  for (const file of ["accounts", "activity-telemetry"]) {
    await pool.query(await readFile(`db/${file}.sql`, "utf8"));
  }

  let time = "2026-03-01T23:59:59.999Z";
  await using server = startLogin(0, config, { now: () => new Date(time) });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const map = `http://127.0.0.1:${address.port}/en/map`;
  const brazil = map + "?country=BR&region=BR-SP";

  async function accounts(inRegion: number, countryOnly = 0) {
    await pool.query("DELETE FROM global_accounts");
    await pool.query(`
      INSERT INTO global_accounts (verified_email, preferred_locale, country, region)
      SELECT 'synthetic-' || n || '@example.test', 'en', 'BR',
             CASE WHEN n <= $1::integer THEN 'BR-SP' END
      FROM generate_series(1, $1::integer + $2::integer) AS n
      UNION ALL SELECT 'unlocated@example.test', 'en', NULL, NULL
    `, [inRegion, countryOnly]);
  }

  function report(geography: string, count: number, date = "2026-03-01", site = "partner.example.test", metric = "views") {
    return pool.query(`
      INSERT INTO activity_telemetry (reporting_date, geographic_code, site, metric, count)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (reporting_date, geographic_code, site, metric) DO UPDATE SET count = EXCLUDED.count
    `, [date, geography, site, metric, count]);
  }

  async function pageHtml() {
    const response = await fetch(brazil);
    assert.equal(response.status, 200);
    return response.text();
  }

  function expectShades(html: string, country: string, region: string) {
    assert.match(html, new RegExp(`<path data-country="BR" data-shade="${country}"`));
    assert.match(html, new RegExp(`<tr id="region-BR-SP" data-shade="${region}"`));
  }

  await t.test("the five-account floors are independent and neutral has identical public output", async () => {
    await report("BR-SP", 5237);
    const neutral = await pageHtml();
    assert.match(neutral, /viewBox="0 0 720 360"/);
    expectShades(neutral, "neutral", "neutral");
    for (const smallCommunity of [1, 4]) {
      await accounts(smallCommunity);
      assert.equal(await pageHtml(), neutral);
    }
    await accounts(4, 1);
    expectShades(await pageHtml(), "low", "neutral");
    await accounts(5);
    expectShades(await pageHtml(), "low", "low");
  });

  await t.test("each shade requires both its account and activity bands", async () => {
    await pool.query("TRUNCATE activity_telemetry");
    await accounts(100);
    expectShades(await pageHtml(), "low", "low");

    for (const [registered, events, shade] of [
      [100, 49, "low"],
      [100, 50, "medium"],
      [100, 499, "medium"],
      [100, 500, "high"],
      [99, 500, "medium"],
      [25, 500, "medium"],
      [24, 500, "low"],
    ] as const) {
      await accounts(registered);
      await report("BR-SP", events);
      expectShades(await pageHtml(), shade, shade);
    }
  });

  await t.test("a country prefers an inclusive report per date, site and metric, even at zero", async () => {
    await pool.query("TRUNCATE activity_telemetry");
    await accounts(100);
    await report("BR", 49);
    await report("BR-SP", 1);
    expectShades(await pageHtml(), "low", "low");
    await report("BR-SP", 500);
    expectShades(await pageHtml(), "low", "high");

    await report("BR", 0);
    await report("BR-SP", 18, "2026-02-28");
    await report("BR-RJ", 30, "2026-02-28");
    await report("BR-RJ", 1, "2026-03-01", "partner.example.test", "edits");
    expectShades(await pageHtml(), "low", "high");
    await report("BR-RJ", 1, "2026-03-01", "other.example.test");
    expectShades(await pageHtml(), "medium", "high");
    assert.match(await pageHtml(), /<tr id="region-BR-RJ" data-shade="neutral"/);
  });

  await t.test("the window rolls over at UTC midnight and spans exactly 30 reporting dates", async () => {
    await pool.query("TRUNCATE activity_telemetry");
    await accounts(100);
    await report("BR-SP", 500, "2026-01-30");
    await report("BR-SP", 50, "2026-03-02");
    expectShades(await pageHtml(), "low", "low");

    await report("BR-SP", 500, "2026-01-31");
    expectShades(await pageHtml(), "high", "high");
    time = "2026-03-02T00:00:00.000Z";
    expectShades(await pageHtml(), "medium", "medium");
  });

  await t.test("browser selection and public text agree with and without JavaScript", async () => {
    await pool.query("TRUNCATE activity_telemetry");
    const browser = await chromium.launch();
    try {
      let serverHtml: string | undefined;
      for (const javaScriptEnabled of [false, true]) {
        await accounts(4, 21);
        await report("BR-SP", 5237, "2026-03-02");
        const context = await browser.newContext({ javaScriptEnabled });
        try {
          const page = await context.newPage();
          await page.goto(new URL(".", map).href);
          await page.getByRole("link", { name: "Activity map" }).click();
          const country = page.locator('path[data-country="BR"]');
          assert.equal(await country.locator("title").textContent(), "Brazil · Medium");
          assert.equal(await country.getAttribute("data-shade"), "medium");
          const countryPicker = page.getByLabel("Country", { exact: true });
          await countryPicker.selectOption("BR");
          assert.equal(await country.evaluate(path => path.classList.contains("map-highlight")), javaScriptEnabled);
          await page.getByRole("button", { name: "Use this country" }).click();
          assert.equal(await page.locator("#map-selection p[data-shade]").textContent(), "Activity shade · Medium");

          await page.getByLabel("Subdivision", { exact: true }).selectOption("BR-SP");
          const navigation = page.waitForNavigation();
          await page.getByRole("button", { name: "Show subdivision" }).click();
          const response = await navigation;
          assert.ok(response);
          assert.equal(response.status(), 200);
          const selectedRegion = page.getByRole("row", { name: "São Paulo Neutral" });
          assert.equal(await selectedRegion.getAttribute("aria-current"), "true");
          assert.equal(await selectedRegion.getAttribute("data-shade"), "neutral");
          const html = await response.text();
          assert.doesNotMatch(html, /5237|synthetic-\d+@example\.test|unlocated@example\.test|partner\.example\.test|account.band|activity.band|residual/i);
          if (serverHtml !== undefined) assert.equal(html, serverHtml);
          serverHtml = html;

          // Swap the component bands while preserving the country's final medium shade
          // and the region's neutral shade. The public output should be identical.
          const rendered = await page.content();
          await accounts(1, 99);
          await report("BR-SP", 50, "2026-03-02");
          const updated = await page.reload();
          assert.ok(updated);
          assert.equal(await updated.text(), html);
          assert.equal(await page.content(), rendered);

          await page.getByRole("link", { name: "United States · Neutral", exact: true }).press("Enter");
          await page.getByRole("heading", { name: "United States", exact: true }).waitFor();
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }
  });
});
