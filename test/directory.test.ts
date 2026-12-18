import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { Pool } from "pg";
import { chromium } from "playwright";
import { accountFixture, grantDirectoryPermissions, grantLegacyPermissions, verificationLink } from "./support/accounts.js";

async function prepareWebRole(pool: Pool) {
  await pool.query(await readFile("db/directory.sql", "utf8"));
  await pool.query(`
    CREATE ROLE login_web LOGIN;
    GRANT SELECT, INSERT, UPDATE, DELETE ON global_accounts, account_passwords, account_sessions,
      pending_registrations, account_attempts, account_recovery_tokens TO login_web;
    GRANT SELECT ON place_countries, place_subdivisions TO login_web;
  `);
  await grantLegacyPermissions(pool);
  await grantDirectoryPermissions(pool);
  return "login_web";
}

test("a contributor submits a pending Directory Entry through localized forms without JavaScript", async (t) => {
  await using fixture = await accountFixture(t, true, prepareWebRole);
  const { origin, mailbox, pool } = fixture;
  const email = "directory-contributor@example.test";
  const password = "synthetic directory password";
  assert.equal((await fixture.signup(email, password)).status, 200);
  const token = verificationLink(mailbox[0]).searchParams.get("token")!;
  assert.equal((await fixture.post("verify", { token, password })).status, 200);

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ javaScriptEnabled: false });
    await page.goto(origin + "/pt-BR/login");
    await page.getByLabel("E-mail").fill(email);
    await page.getByLabel("Senha", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("button", { name: "Pular por agora" }).click();
    await page.goto(origin + "/pt-BR/directory/submit");

    await page.getByLabel("Nome público").fill("Synthetic SignWriting School");
    await page.getByLabel("Categoria").selectOption("school");
    await page.getByLabel("País", { exact: true }).selectOption("BR");
    await page.getByRole("button", { name: "Atualizar subdivisões" }).click();
    assert.equal(await page.getByLabel("Nome público").inputValue(), "Synthetic SignWriting School");
    await page.getByLabel("Subdivisão").selectOption("BR-SP");
    await page.getByLabel("Uso de SignWriting").fill("Synthetic classroom description");
    await page.getByLabel("Site público").fill("https://school.example.test/");
    await page.getByLabel("Evidências privadas").fill("Only for the reviewer");
    await page.getByRole("button", { name: "Enviar local para análise" }).click();
    assert.equal(await page.getByRole("status").innerText(), "Envio pendente de análise.");
    await page.reload();
    assert.equal(await page.getByRole("status").innerText(), "Envio pendente de análise.");

    assert.deepEqual((await pool.query(`
      SELECT verified_email, status, name, category, directory_entries.country, directory_entries.region, description, website, evidence
      FROM directory_entries JOIN global_accounts ON account_id = submitter_id
    `)).rows, [{
      verified_email: email, status: "pending", name: "Synthetic SignWriting School", category: "school",
      country: "BR", region: "BR-SP", description: "Synthetic classroom description",
      website: "https://school.example.test/", evidence: "Only for the reviewer",
    }]);
    const directory = await fetch(origin + "/pt-BR/directory");
    assert.equal(directory.status, 200);
    assert.doesNotMatch(await directory.text(), /Synthetic SignWriting School|Only for the reviewer|directory-contributor/);

    await page.getByRole("link", { name: "Diretório de SignWriting" }).click();
    await page.getByRole("link", { name: "Enviar local para análise" }).click();
    await page.getByLabel("Nome público").fill("Synthetic Antarctic Station");
    await page.getByLabel("Categoria").selectOption("place-of-interest");
    await page.getByLabel("País", { exact: true }).selectOption("AQ");
    await page.getByRole("button", { name: "Atualizar subdivisões" }).click();
    await page.getByText("Este país não tem subdivisões na lista.").waitFor();
    assert.equal(await page.getByLabel("Subdivisão").count(), 0);
    await page.getByLabel("Uso de SignWriting").fill("Synthetic station signage");
    await page.getByRole("button", { name: "Enviar local para análise" }).click();
    assert.equal(await page.getByRole("status").innerText(), "Envio pendente de análise.");
    assert.deepEqual((await pool.query(`
      SELECT status, country, region, website, evidence FROM directory_entries WHERE name = 'Synthetic Antarctic Station'
    `)).rows, [{ status: "pending", country: "AQ", region: null, website: null, evidence: null }]);

    await page.locator("header summary").click();
    await page.getByRole("link", { name: "English", exact: true }).click();
    assert.equal(await page.getByRole("status").innerText({ timeout: 3_000 }), "Your submission is pending review.");
  } finally {
    await browser.close();
  }
});

test("the submission form rejects unauthenticated, incomplete, and invalid requests", async (t) => {
  await using fixture = await accountFixture(t, true, prepareWebRole);
  const { origin, mailbox, pool, post } = fixture;
  const route = "directory/submit";
  const anonymous = await fetch(origin + "/en/" + route, { redirect: "manual" });
  assert.equal(anonymous.status, 303);
  assert.equal(anonymous.headers.get("location"), "/en/login?task=directory/submit");
  const fields = {
    name: "Synthetic library", category: "place-of-interest", country: "BR", region: "BR-SP",
    description: "Synthetic reading group",
  };
  const denied = await post(route, fields);
  assert.equal(denied.status, 303);
  assert.equal(denied.headers.get("location"), "/en/login?task=directory/submit");

  async function signIn(email: string) {
    const password = "synthetic directory password";
    assert.equal((await fixture.signup(email, password)).status, 200);
    const token = verificationLink(mailbox.at(-1)!).searchParams.get("token")!;
    assert.equal((await post("verify", { token, password })).status, 200);
    const login = await post("login", { email, password });
    assert.equal(login.status, 303);
    return login.headers.getSetCookie()[0].split(";")[0];
  }
  const session = await signIn("library-contributor@example.test");
  const other = await signIn("other-contributor@example.test");
  const invalidFields: Record<string, string>[] = [
    { name: "  " }, { name: "a".repeat(121) }, { category: "" }, { category: "museum" }, { description: "" },
    { country: "" }, { country: "ZZ" }, { region: "" }, { region: "US-CA" }, { country: "AQ" },
    { region: "BR-\0" }, { website: "javascript:alert(1)" }, { evidence: "a".repeat(1001) },
  ];
  for (const invalid of invalidFields) {
    const response = await post(route, { ...fields, ...invalid }, undefined, session);
    assert.equal(response.status, 422, JSON.stringify(invalid));
    assert.match(await response.text(), /role="alert"/);
  }
  const invalidToken = await post(route, { ...fields, csrf: "wrong" }, undefined, session);
  assert.equal(invalidToken.status, 403);
  assert.equal((await pool.query("SELECT 1 FROM directory_entries")).rowCount, 0);

  const invalidCountryRegion = await post(route, { ...fields, country: "AQ" }, undefined, session);
  assert.match(await invalidCountryRegion.text(), /Submit again without a subdivision for this country/);

  const unicodeName = "𐀀".repeat(120);
  const submission = await post(route, {
    ...fields, name: unicodeName, website: "HTTPS://library.example.test/", evidence: "Synthetic private context",
  }, undefined, session);
  assert.equal(submission.status, 303);
  const confirmation = origin + submission.headers.get("location");
  const expired = await fetch(confirmation + "?discard=private", { redirect: "manual" });
  assert.equal(expired.headers.get("location"), "/en/login?task=" + new URL(confirmation).pathname.slice(4));
  assert.equal((await fetch(confirmation, { headers: { cookie: other } })).status, 404);
  const owner = await fetch(confirmation, { headers: { cookie: session } });
  assert.equal(owner.status, 200);
  assert.match(owner.headers.get("cache-control") ?? "", /no-store/);
  assert.doesNotMatch(await owner.text(), /Synthetic private context/);

  // An upgrade preserves already-approved entries under the new public view.
  await pool.query("UPDATE directory_entries SET status = 'approved'");
  await pool.query(await readFile("db/directory.sql", "utf8"));
  const directory = await fetch(origin + "/en/directory", { headers: { cookie: session } });
  assert.equal(directory.status, 200);
  const page = await directory.text();
  assert.ok(page.includes(unicodeName));
  assert.match(page, /href="HTTPS:\/\/library\.example\.test\/"/);
  assert.doesNotMatch(page, /Synthetic private context|library-contributor@example.test/);
});
