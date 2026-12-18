import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { setInterval } from "node:timers/promises";
import { chromium } from "playwright";
import { accountFixture } from "./support/accounts.js";

const email = "devices@example.test";
const password = "synthetic password";

function get(origin: string, path: string, cookie: string) {
  return fetch(origin + "/en/" + path, { headers: { cookie }, redirect: "manual" });
}

test("Security opens a private Sessions list with activity for this device and only live devices of this holder", async t => {
  await using f = await accountFixture(t);
  const first = await f.register(email, password);
  await f.post("profile", { action: "skip" }, undefined, first);
  const home = await get(f.origin, "account", first);
  assert.match(await home.text(), /href="\/en\/sessions">Sessions/);
  const list = (cookie: string) => get(f.origin, "sessions", cookie);
  assert.equal((await list("")).headers.get("location"), "/en/login?task=sessions");
  await f.register("someone-else@example.test", password);
  const alone = await list(first);
  assert.equal(alone.headers.get("cache-control"), "private, no-store");
  assert.match(await alone.text(), /signed in on this device only/);
  f.advance(60_000);
  const login = await f.post("login?task=sessions", { email, password });
  assert.equal(login.headers.get("location"), "/en/sessions");
  const second = login.headers.getSetCookie()[0].split(";")[0];
  const html = await (await list(second)).text();
  assert.match(html, /This device[\s\S]*2026-12-12T12:01:00.000Z[\s\S]*Other devices[\s\S]*Last active[\s\S]*2026-12-12T12:00:00.000Z/);
  assert.doesNotMatch(html, /signed in on this device only/);
  for (const cookie of [first, second]) {
    const token = cookie.split("=")[1];
    assert.ok(!html.includes(token));
    assert.ok(!html.includes(createHash("sha256").update(token).digest("hex")));
  }
  f.advance(119 * 60_000);
  assert.match(await (await list(second)).text(), /signed in on this device only/);
  assert.equal((await list(first)).headers.get("location"), "/en/login?task=sessions");
});

async function anotherSession(f: Awaited<ReturnType<typeof accountFixture>>) {
  const response = await f.post("login", { email, password });
  assert.equal(response.status, 303);
  return response.headers.getSetCookie()[0].split(";")[0];
}

async function otherDevice(origin: string, session: string) {
  const html = await (await get(origin, "sessions", session)).text();
  const reference = html.match(/href="\/en\/sessions\?end=([^"]+)"/)?.[1];
  assert.ok(reference);
  return reference;
}

test("only the holder can inspect and end the chosen device, including on a repeated submission", async t => {
  await using f = await accountFixture(t);
  const here = await f.register(email, password);
  const target = await anotherSession(f);
  const foreign = await f.register("another@example.test", password);
  const reference = await otherDevice(f.origin, here);
  const confirm = (session: string) => get(f.origin, "sessions?end=" + reference, session);
  const revoke = (session: string, fields = {}) => f.post("sessions", { end: reference, ...fields }, undefined, session);
  // Neither a different holder nor the selected device itself can use this action.
  for (const session of [foreign, target]) {
    for (const denied of [await confirm(session), await revoke(session)]) {
      assert.equal(denied.status, 403);
      assert.doesNotMatch(await denied.text(), /Last active|2026-12-12/);
    }
  }
  assert.equal((await revoke(here, { csrf: "" })).status, 403);
  assert.equal((await revoke("")).headers.get("location"), "/en/login?task=sessions");
  const decision = await confirm(here);
  assert.equal(decision.status, 200);
  assert.match(await decision.text(), /Sign out[\s\S]*Stay signed in/);
  assert.equal((await get(f.origin, "sessions", target)).status, 200);
  const result = await revoke(here);
  assert.equal(result.status, 200);
  assert.match(await result.text(), /signed out[\s\S]*signed in on this device only/);
  assert.equal((await revoke(here)).status, 403);
  assert.equal((await get(f.origin, "sessions", target)).headers.get("location"), "/en/login?task=sessions");
  for (const active of [here, foreign]) assert.equal((await get(f.origin, "sessions", active)).status, 200);
});

test("enhanced Sessions shows local time and keeps the selected device when switching to Arabic", async t => {
  await using f = await accountFixture(t);
  const older = await f.register(email, password);
  f.advance(10 * 60_000);
  const newer = await anotherSession(f);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ timezoneId: "America/Chicago", viewport: { width: 768, height: 1024 } });
  await page.goto(f.origin + "/en/sessions");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Show password" }).click();
  assert.equal(await page.getByLabel("Password", { exact: true }).getAttribute("type"), "text");
  await page.getByRole("button", { name: "Sign in" }).click();
  assert.match(await page.innerText("main"), /6:00:00 AM CST/);
  await page.getByRole("link", { name: "Sign out other device" }).last().press("Enter");
  assert.match(await page.innerText("main"), /6:00:00 AM CST/);
  await page.locator("summary").click();
  await page.getByRole("link", { name: "العربية" }).click();
  assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
  await page.getByRole("button", { name: "تسجيل الخروج", exact: true }).press("Enter");
  assert.match(await page.getByRole("status").innerText(), /الجهاز المحدد/);
  assert.equal((await get(f.origin, "sessions", older)).status, 303);
  assert.equal((await get(f.origin, "sessions", newer)).status, 200);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("link", { name: "تسجيل الخروج من هنا" }).click();
  await page.getByRole("button", { name: "تسجيل الخروج", exact: true }).click();
  assert.equal(page.url(), f.origin + "/ar/signed-out");
  assert.equal((await page.request.get(f.origin + "/ar/sessions", { maxRedirects: 0 })).status(), 303);
  assert.equal((await get(f.origin, "sessions", newer)).status, 200);
});

async function duringRevocation(f: Awaited<ReturnType<typeof accountFixture>>, here: string, change: () => Promise<void>) {
  const end = await otherDevice(f.origin, here);
  const lock = await f.pool.connect();
  try {
    await lock.query("BEGIN");
    await lock.query("SELECT 1 FROM account_sessions WHERE reference = $1 FOR UPDATE", [end]);
    const pending = f.post("sessions", { end }, undefined, here);
    for await (const _ of setInterval(10, undefined, { signal: AbortSignal.timeout(1500) })) {
      if ((await f.pool.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock'")).rowCount) break;
    }
    await change();
    return pending;
  } finally {
    await lock.query("ROLLBACK");
    lock.release();
  }
}

test("a device that signs in while revocation waits appears in the resulting list", async t => {
  await using f = await accountFixture(t);
  const here = await f.register(email, password);
  const selected = await anotherSession(f);
  const result = await duringRevocation(f, here, async () => { await anotherSession(f); });
  assert.equal(result.status, 200);
  assert.match(await result.text(), /signed out[\s\S]*Sign out other device/);
  assert.equal((await get(f.origin, "sessions", selected)).status, 303);
});

test("a holder whose session expires while waiting for the target cannot revoke it", async t => {
  await using f = await accountFixture(t);
  const here = await f.register(email, password);
  const hour = 60 * 60_000;
  for (let i = 0; i < 7; i++) {
    f.advance(hour);
    assert.equal((await get(f.origin, "sessions", here)).status, 200);
  }
  const target = await anotherSession(f);
  const result = await duringRevocation(f, here, async () => { f.advance(hour); });
  assert.equal(result.status, 403);
  assert.doesNotMatch(await result.text(), /Last active|signed out/);
  assert.equal((await get(f.origin, "sessions", target)).status, 200);
  assert.equal((await get(f.origin, "sessions", here)).status, 303);
});
