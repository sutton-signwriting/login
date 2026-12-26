import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { chromium } from "playwright";
import { accountFixture, prepareLegacyWebRole } from "./support/accounts.js";

async function profileBrowser(t: TestContext, origin: string, session: string, javaScriptEnabled: boolean) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled, viewport: { width: 390, height: 844 } });
  const [name, value] = session.split("=");
  await page.context().addCookies([{ name, value, url: origin.replace("http:", "https:") }]);
  return page;
}

test("Profile and languages opens the saved profile before editing", async t => {
  await using f = await accountFixture(t, true);
  const session = await f.register("profile@example.test", "synthetic profile password");
  await f.post("profile", { action: "skip" }, undefined, session);
  const page = await profileBrowser(t, f.origin, session, false);
  await page.goto(f.origin + "/pt-BR/account");
  await page.getByRole("link", { name: "Perfil e idiomas" }).click();
  const edit = page.getByRole("link", { name: "Editar perfil" });
  assert.ok(await edit.isVisible());
  await edit.click();
  const display = page.getByLabel("Nome de exibição", { exact: true });
  await display.fill("Sol");
  await page.getByLabel("Compartilhar nome de exibição").check();
  const preview = page.getByRole("button", { name: "Prévia do compartilhamento" });
  assert.ok(await preview.isVisible());
  await preview.click();
  const shared = page.getByRole("region", { name: "Prévia do compartilhamento" });
  const draft = await shared.innerText();
  assert.match(draft, /Sol/);
  assert.doesNotMatch(draft, /profile@example|Português|English/);
  const beforeSave = await page.request.get(f.origin + "/pt-BR/profile");
  assert.match(await beforeSave.text(), /Nenhum dado é compartilhado/);
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  assert.match(await page.getByRole("status").innerText(), /Perfil salvo/);
  await page.reload();
  assert.equal(await page.getByRole("status").count(), 0);
  assert.equal(await shared.innerText(), draft);
  await edit.click();
  await display.fill("Lua");
  await page.locator("body > details > summary").click();
  await page.getByRole("button", { name: "English" }).click({ timeout: 3000 });
  assert.equal(await page.getByLabel("Display name", { exact: true }).inputValue(), "Lua");
  await page.locator("body > details > summary").click();
  await page.getByRole("button", { name: "Português (Brasil)" }).click();
  await preview.click();
  assert.match(await shared.innerText(), /Lua/);
  const cancel = page.getByRole("button", { name: "Cancelar" });
  assert.ok(await cancel.isVisible());
  await cancel.click();
  await page.getByRole("button", { name: "Continuar editando" }).click();
  assert.equal(await display.inputValue(), "Lua");
  await cancel.click();
  await page.getByRole("link", { name: "Descartar alterações" }).click();
  assert.equal(await shared.innerText(), draft);
  assert.doesNotMatch(await page.locator("main").innerText(), /Lua/);
  await edit.click();
  await display.fill("Luz");
  await display.press("Enter");
  assert.match(await page.getByRole("status").innerText(), /Perfil salvo/);
  assert.match(await shared.innerText(), /Luz/);
});

test("a reference outage leaves the saved location intact even on blank submissions", async t => {
  await using f = await accountFixture(t, true);
  const session = await f.register("places@example.test", "synthetic profile password");
  const save = (fields: Record<string, string>) => f.post("profile", {
    action: "save", preferred_locale: "en", share_location: "yes", ...fields,
  }, undefined, session);
  const read = async () => (await fetch(f.origin + "/en/profile", { headers: { cookie: session } })).text();
  assert.equal((await save({ country: "US", region: "US-CA" })).status, 303);
  await f.pool.query("ALTER TABLE place_countries RENAME TO unavailable_countries");
  assert.equal((await save({ country: "BR" })).status, 503);
  assert.equal((await save({ country: "", region: "", display_name: "Updated" })).status, 303);
  const summary = await read();
  assert.match(summary, /Updated/);
  assert.ok(summary.includes("US, US-CA"));
  await f.pool.query("ALTER TABLE unavailable_countries RENAME TO place_countries");
  assert.match(await read(), /United States, California/);
  await f.pool.query("DELETE FROM place_subdivisions WHERE code = 'US-CA'");
  const edit = await fetch(f.origin + "/en/profile?edit=1", { headers: { cookie: session } });
  assert.match(await edit.text(), /location picker is temporarily unavailable/);
  assert.equal((await save({ country: "US", region: "US-CA", display_name: "Still here" })).status, 303);
  assert.match(await read(), /Still here/);
  assert.match(await read(), /United States, US-CA/);
  await f.pool.query("INSERT INTO place_subdivisions (country, code, name) VALUES ('US', 'US-CA', 'California')");
  assert.equal((await save({ country: "", region: "" })).status, 303);
  assert.doesNotMatch(await read(), /California/);
});

test("enhanced profile refreshes subdivisions without losing edits", async t => {
  await using f = await accountFixture(t, true);
  const session = await f.register("enhanced@example.test", "synthetic profile password");
  const page = await profileBrowser(t, f.origin, session, true);
  await page.goto(f.origin + "/pt-BR/profile");
  const display = page.getByLabel("Nome de exibição", { exact: true });
  await display.fill("Sol");
  const country = page.getByLabel("País", { exact: true });
  const region = page.getByLabel("Subdivisão", { exact: true });
  await country.selectOption("BR");
  await region.selectOption("BR-SP", { timeout: 3000 });
  await country.selectOption("US");
  await region.locator('option[value="US-CA"]').waitFor({ state: "attached", timeout: 3000 });
  assert.equal(await region.inputValue(), "");
  assert.equal(await display.inputValue(), "Sol");
});

test("only complete SignWriting Names save and repeated names render for each holder", async t => {
  await using f = await accountFixture(t);
  const sessions = await Promise.all(["first", "second"].map(name =>
    f.register(name + "@example.test", "synthetic profile password")));
  const fsw = "M518x529S10000500x500";
  const swu = "𝠃𝤘𝤣񀀁𝤆𝤆";
  for (const cookie of sessions) {
    const save = (sign: string) => f.post("profile", {
      action: "save", preferred_locale: "en", signwriting_name: sign, display_name: "Same name",
    }, undefined, cookie);
    const read = async () => (await fetch(f.origin + "/en/profile", { headers: { cookie } })).text();
    for (const [sign, tag] of [[fsw, "fsw-sign"], [swu, "sgnw-sign"]]) {
      assert.equal((await save(sign + " " + sign)).status, 303);
      const rejected = await save(sign + " " + sign.slice(0, -2));
      assert.equal(rejected.status, 422);
      assert.match(await rejected.text(), /role="alert".*FSW or SWU/);
      const summary = await read();
      assert.equal(summary.split("<" + tag + " ").length - 1, 2);
      assert.match(summary, /Same name/);
      assert.match(summary, /No details are shared/);
    }
  }
});

test("profile rejects unsupported sign languages and preserves safe edits", async t => {
  await using f = await accountFixture(t, true);
  const session = await f.register("languages@example.test", "synthetic profile password");
  const submit = (language: string, name: string) => f.post("profile", {
    action: "save", display_name: name, preferred_locale: "ar", preferred_sign_languages: language,
  }, undefined, session);
  assert.equal((await submit("ase", "Saved")).status, 303);
  const rejected = await submit("forged", "Draft");
  assert.equal(rejected.status, 422);
  assert.match(await rejected.text(), /value="Draft"/);
  const saved = await fetch(f.origin + "/en/profile", { headers: { cookie: session } });
  assert.match(await saved.text(), /Saved[\s\S]*American Sign Language/);
});

for (const javaScript of [false, true]) {
  test(`translated language choices with JavaScript ${javaScript ? "on" : "off"}`, async t => {
    await using f = await accountFixture(t, true);
    const session = await f.register("choices@example.test", "synthetic profile password");
    await f.post("profile", { action: "skip" }, undefined, session);
    const page = await profileBrowser(t, f.origin, session, javaScript);
    page.setDefaultTimeout(10000);
    await page.goto(f.origin + "/pt-BR/profile?edit=1");
    const spoken = page.getByLabel("Idioma de interface preferido");
    assert.equal(await spoken.locator('option[value="ar"]').innerText(), "Árabe");
    await spoken.selectOption({ label: "Árabe" });
    const signs = page.locator('select[name="preferred_sign_languages"]');
    const add = page.getByRole("button", { name: "Adicionar língua de sinais" });
    await signs.first().selectOption({ label: "Língua de sinais americana" });
    await add.click();
    if (javaScript) {
      assert.ok(await signs.nth(1).evaluate(select => select === document.activeElement));
      assert.ok(await signs.nth(1).locator('option[value="ase"]').isDisabled());
    }
    await page.getByRole("button", { name: "Cancelar adição" }).click();
    assert.equal(await signs.count(), 1);
    await add.click();
    await signs.nth(1).selectOption({ label: "Língua brasileira de sinais" });
    await add.click();
    await signs.nth(2).selectOption({ label: "Língua de sinais francesa" });
    await page.locator('[name="share_sign_languages"]').check();
    await page.getByRole("button", { name: "Prévia do compartilhamento" }).click();
    assert.match(await page.getByRole("region").innerText(),
      /Língua de sinais americana, Língua brasileira de sinais, Língua de sinais francesa/);
    const save = page.getByRole("button", { name: "Salvar", exact: true });
    await save.click();
    await page.getByRole("link", { name: "Editar perfil" }).click();
    assert.equal(await signs.nth(1).inputValue(), "bzs");
    if (!javaScript) {
      await add.click();
      await signs.nth(3).selectOption("ase");
      await save.click();
      await page.getByRole("link", { name: "Editar perfil" }).click();
      assert.equal(await signs.count(), 3);
    }
    await signs.nth(1).selectOption("");
    await save.click();
    await page.goto(f.origin + "/ar/profile");
    assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
    assert.match(await page.locator("main > dl").innerText(), /العربية[\s\S]*لغة الإشارة الأمريكية, لغة الإشارة الفرنسية/);
    assert.doesNotMatch(await page.locator("main").innerText(), /البرازيلية/);
    assert.match(await page.getByRole("region").innerText(), /لغة الإشارة الأمريكية, لغة الإشارة الفرنسية/);
    await page.goto(f.origin + "/pt-BR/profile?edit=1");
    await signs.nth(1).selectOption("");
    await signs.first().selectOption("");
    await save.click();
    await page.getByRole("link", { name: "Editar perfil" }).click();
    assert.equal(await signs.count(), 1);
    assert.equal(await signs.first().inputValue(), "");
    assert.equal(await spoken.inputValue(), "ar");
    await page.context().close();
  });
}

test("older sign language names require explicit replacement or removal", async t => {
  await using f = await accountFixture(t, true);
  const session = await f.register("previous@example.test", "synthetic profile password");
  await f.pool.query(`UPDATE global_accounts SET profile_completed = true,
    preferred_sign_languages = ARRAY['ASL', 'Libras', 'Other name'] WHERE verified_email = 'previous@example.test'`);
  const page = await profileBrowser(t, f.origin, session, false);
  await page.goto(f.origin + "/en/profile?edit=1");
  assert.equal(await page.getByLabel("Sign language 1").inputValue(), "ase");
  assert.equal(await page.getByLabel("Sign language 2").inputValue(), "bzs");
  await page.getByLabel("Display name", { exact: true }).fill("Updated");
  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.click();
  assert.match(await page.getByRole("alert").innerText(), /listed sign language/);
  const previous = page.getByLabel("Sign language 3");
  assert.equal(await previous.inputValue(), "Other name");
  const unchanged = await page.request.get(f.origin + "/en/profile");
  assert.match(await unchanged.text(), /Other name/);
  await previous.selectOption("");
  await save.click();
  const summary = await page.locator("main > dl").innerText();
  assert.match(summary, /Updated[\s\S]*American Sign Language, Brazilian Sign Language/);
  assert.doesNotMatch(summary, /Other name/);
  await page.context().close();
});

test("historical reservations block forged handle selection while registration and other edits stay open", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const cookie = await f.register("writer@example.test", "synthetic profile password");
  const save = (username: string, display_name: string) => f.post("profile", {
    action: "save", preferred_locale: "en", username, display_name,
  }, undefined, cookie);
  const read = async () => (await fetch(f.origin + "/en/profile", { headers: { cookie } })).text();
  const closed = await save("NewWriter", "Rejected");
  assert.equal(closed.status, 422);
  assert.match(await closed.text(), /Handle selection is not open/);
  assert.doesNotMatch(await read(), /Rejected|NewWriter/i);
  assert.equal((await save("", "River")).status, 303);
  assert.match(await read(), /<bdi>River<\/bdi>/);
  const names = ["River", "RIVER", " two ", "Kelvin", "@writer", "Admin"];
  await f.pool.query("INSERT INTO legacy_claim_accounts (source, legacy_username) SELECT 'sp20', unnest($1::text[])", [names]);
  async function reconcile(expected: string[]) {
    const { rows: [result] } = await f.pool.query("SELECT reconcile_handles($1) AS ready", [expected]);
    return result.ready;
  }
  assert.equal(await reconcile(names.slice(1)), false);
  assert.equal((await save("NewWriter", "Rejected")).status, 422);
  assert.doesNotMatch(await read(), /Rejected/);
  assert.equal(await reconcile(names), true);
  await f.pool.query(`
    INSERT INTO legacy_claim_accounts (source, legacy_username) VALUES ('sp20', 'River') ON CONFLICT DO NOTHING;
    DELETE FROM legacy_claim_accounts WHERE legacy_username = 'Absent';
    INSERT INTO legacy_claim_accounts (source, legacy_username) VALUES ('other', 'NewWriter');
  `);
  assert.equal((await save("NewWriter", "River")).status, 303);
  assert.match(await read(), /@newwriter/);
  assert.equal(await reconcile(["river", ...names.slice(1)]), false);
  assert.equal((await save("OtherName", "Rejected")).status, 422);
  const unchanged = await read();
  assert.match(unchanged, /@newwriter/);
  assert.doesNotMatch(unchanged, /Rejected/);
  assert.equal(await reconcile(names), true);
  const denied = await save("rIvEr", "Rejected");
  assert.equal(denied.status, 422);
  const alert = await denied.text();
  assert.match(alert, /reserved.*SignPuddle/i);
  assert.match(alert, /href="\/en\/connect-signpuddle"/);
  assert.doesNotMatch(await read(), /Rejected/);
  assert.match(await read(), /@newwriter/);
  for (const name of ["two", "kelvin", "writer", "X".repeat(32)]) {
    assert.equal((await save(name, "River")).status, 303);
    assert.ok((await read()).includes("@" + name.toLowerCase()));
  }
  for (const name of ["ADMIN", "@valid", "ab", "x".repeat(33)]) {
    const invalid = await save(name, "Rejected");
    assert.equal(invalid.status, 422);
    assert.match(await invalid.text(), name === "ADMIN" ? /reserved by this site/ : /follows the format/);
    assert.doesNotMatch(await read(), /Rejected/);
  }
});

test("historical reservations flag exact collisions for administrators without reassigning a handle", async t => {
  await using f = await accountFixture(t);
  const cookie = await f.register("existing@example.test", "synthetic profile password");
  const { rows: [holder] } = await f.pool.query("UPDATE global_accounts SET username = 'river' RETURNING account_id");
  const save = (username: string) => f.post("profile", {
    action: "save", preferred_locale: "en", username, display_name: "Existing writer",
  }, undefined, cookie);
  assert.equal((await save("River")).status, 303);
  await f.pool.query(`
    INSERT INTO legacy_claim_accounts (source, legacy_username) VALUES ('sp20', 'River'), ('sp20', 'RIVER');
    SELECT reconcile_handles(ARRAY['RIVER', 'River']);
  `);
  const collisions = await f.pool.query("SELECT account_id, legacy_username FROM historical_handle_collisions ORDER BY legacy_username");
  assert.deepEqual(collisions.rows, [{ ...holder, legacy_username: "RIVER" }, { ...holder, legacy_username: "River" }]);
  const form = await fetch(f.origin + "/en/profile?edit=1", { headers: { cookie } });
  assert.match(await form.text(), /administrator/);
  const other = await f.register("other@example.test", "synthetic profile password");
  const denied = await f.post("profile", { action: "save", preferred_locale: "en", username: "River" }, undefined, other);
  assert.equal(denied.status, 422);
  assert.match(await denied.text(), /role="alert".*administrator.*href="\/en\/connect-signpuddle"/);
  assert.deepEqual((await f.pool.query("SELECT verified_email, username FROM global_accounts ORDER BY verified_email")).rows, [
    { verified_email: "existing@example.test", username: "river" },
    { verified_email: "other@example.test", username: null },
  ]);
  assert.equal((await save("river")).status, 303);
  const summary = await fetch(f.origin + "/en/profile", { headers: { cookie } });
  assert.match(await summary.text(), /Existing writer[\s\S]*@river/);
  await f.pool.query("INSERT INTO legacy_claim_accounts (source, legacy_username) VALUES ('sp20', 'NewName')");
  assert.equal((await save("unrelated")).status, 422);
  const unchanged = await fetch(f.origin + "/en/profile", { headers: { cookie } });
  assert.match(await unchanged.text(), /@river/);
});

for (const lock of ["account", "import"]) {
  test(`historical reservations are rechecked after waiting for the ${lock} lock`, async t => {
    await using f = await accountFixture(t);
    const cookie = await f.register("waiting@example.test", "synthetic profile password");
    await f.pool.query(`
      INSERT INTO legacy_claim_accounts (source, legacy_username) VALUES ('sp20', 'Existing');
      SELECT reconcile_handles(ARRAY['Existing']);
    `);
    const importer = await f.pool.connect();
    try {
      await importer.query("BEGIN");
      const insert = "INSERT INTO legacy_claim_accounts (source, legacy_username) VALUES ('sp20', 'INCOMING')";
      await importer.query(lock === "account" ? "SELECT account_id FROM global_accounts FOR UPDATE" : insert);
      const pending = f.post("profile", {
        action: "save", preferred_locale: "en", username: "Incoming", display_name: "Rejected",
      }, undefined, cookie);
      const deadline = Date.now() + 5000;
      while (!(await importer.query("SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))")).rowCount) {
        assert.ok(Date.now() < deadline, `Profile save did not wait for the ${lock} lock`);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      if (lock === "account") await importer.query(insert);
      await importer.query("COMMIT");
      assert.equal((await pending).status, 422);
      const profile = await fetch(f.origin + "/en/profile", { headers: { cookie } });
      assert.doesNotMatch(await profile.text(), /Rejected|incoming/i);
    } finally {
      await importer.query("ROLLBACK");
      importer.release();
    }
  });
}

for (const javaScript of [false, true]) {
  test(`protected choices with JavaScript ${javaScript ? "on" : "off"}`, async t => {
    await using f = await accountFixture(t, true);
    const holder = await f.register("holder@example.test", "synthetic profile password");
    const other = await f.register("other@example.test", "synthetic profile password");
    await f.pool.query(`
      INSERT INTO legacy_claim_accounts (source, legacy_username) VALUES ('sp20', 'River'), ('sp20', 'North-2');
      INSERT INTO legacy_identities (source, legacy_username, account_id, protected_handle)
        SELECT source, legacy_username, account_id, lower(legacy_username)
        FROM legacy_claim_accounts CROSS JOIN global_accounts WHERE verified_email = 'holder@example.test';
      SELECT reconcile_handles(ARRAY['River', 'North-2']);
    `);
    await f.post("profile", { action: "skip" }, undefined, holder);
    const page = await profileBrowser(t, f.origin, holder, javaScript);
    await page.goto(f.origin + "/pt-BR/profile?edit=1");
    const choose = (name: string) => page.getByRole("button", { name });
    assert.ok(await choose("@river").isVisible());
    const input = page.locator("input[name=username]");
    await choose("@river").click();
    assert.equal(await input.inputValue({ timeout: 1500 }), "river");
    if (javaScript) assert.ok(await input.evaluate(field => field === document.activeElement));
    assert.ok(await choose("Limpar nome de usuário").isVisible());
    const save = page.getByRole("button", { name: "Salvar", exact: true });
    const edit = page.getByRole("link", { name: "Editar perfil" });
    async function saveAndEdit(expected: string) {
      await save.click();
      assert.ok(await edit.isVisible());
      await edit.click();
      assert.equal(await input.inputValue(), expected);
      if (expected) assert.ok(await page.getByText("Nome de usuário ativo @" + expected).isVisible());
    }
    await saveAndEdit("river");
    await choose("@north-2").click();
    await saveAndEdit("north-2");
    const denied = await f.post("profile", { action: "save", username: "RiVeR", preferred_locale: "en" }, undefined, other);
    assert.equal(denied.status, 422);
    const failure = await denied.text();
    assert.match(failure, /This handle is already in use/);
    assert.doesNotMatch(failure, /North-2|@river/);
    const otherProfile = await fetch(f.origin + "/en/profile", { headers: { cookie: other } });
    assert.doesNotMatch(await otherProfile.text(), /@river|North-2/i);
    await choose("Limpar nome de usuário").click();
    await saveAndEdit("");
    await input.fill("Outra");
    await saveAndEdit("outra");
    await choose("@north-2").click();
    await choose("Cancelar").click();
    await page.getByRole("link", { name: "Descartar alterações" }).click();
    await edit.click();
    assert.equal(await input.inputValue(), "outra");
    await choose("@river").click();
    const display = page.getByLabel("Nome de exibição", { exact: true });
    await display.fill("x".repeat(81));
    await save.click();
    assert.ok(await page.getByRole("alert").isVisible());
    assert.equal(await input.inputValue(), "river");
    assert.ok(await page.getByText("Nome de usuário ativo @outra").isVisible());
    await display.fill("Sol");
    await saveAndEdit("river");
    assert.ok(await choose("@north-2").isVisible());
  });
}

test("handle explanations preserve exact linked spellings and keep other identities private", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const holder = await f.register("holder@example.test", "synthetic profile password");
  await f.register("other@example.test", "synthetic profile password");
  await f.pool.query(`
    INSERT INTO legacy_claim_accounts (source, legacy_username)
      VALUES ('sp20', 'River'), ('sp20', 'RIVER'), ('sp20', ' Old & New '), ('sp20', 'Admin'), ('sp20', 'Lake'), ('sp20', 'LAKE');
    INSERT INTO legacy_identities (source, legacy_username, account_id, protected_handle)
      SELECT source, legacy_username, account_id, CASE WHEN legacy_username = 'River' THEN 'river'
        WHEN legacy_username = 'Lake' THEN 'lake' END
      FROM legacy_claim_accounts JOIN global_accounts
        ON verified_email = CASE WHEN legacy_username = 'River' THEN 'other@example.test' ELSE 'holder@example.test' END;
    UPDATE global_accounts SET username = 'lake' WHERE verified_email = 'other@example.test';
    SELECT reconcile_handles(ARRAY['River', 'RIVER', ' Old & New ', 'Admin', 'Lake', 'LAKE']);
  `);
  const read = async () => (await fetch(f.origin + "/en/profile?edit=1", { headers: { cookie: holder } })).text();
  const html = await read();
  assert.match(html, /RIVER<.*capitalization/);
  assert.doesNotMatch(html, /River|other@example/);
  assert.match(html, / Old &amp; New <.*format/);
  assert.match(html, /Admin<.*reserved/);
  assert.match(html, /Lake<.*administrator/);
  assert.match(html, /LAKE<.*administrator/);
  const denied = await f.post("profile", { action: "save", preferred_locale: "en", username: "LAKE" }, undefined, holder);
  assert.equal(denied.status, 422);
  assert.match(await denied.text(), /role="alert".*administrator/);
  assert.deepEqual((await f.pool.query("SELECT verified_email FROM global_accounts WHERE username = 'lake'")).rows,
    [{ verified_email: "other@example.test" }]);
  assert.match(await read(), /Lake<.*administrator/);
  await f.pool.query("UPDATE global_accounts SET username = NULL WHERE username = 'lake'");
  const available = await read();
  assert.match(available, /LAKE<.*shares your protected handle/);
  assert.equal(available.match(/value="handle:lake"/g)?.length, 1);
});
