import { chromium } from "playwright";
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { startLogin } from "../src/server.js";

test("visitors can navigate localized pages and read regional fallback messages", async (t) => {
  const server = startLogin(0);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  const english = await fetch(base);
  assert.equal(new URL(english.url).pathname, "/en/");
  assert.match(await english.text(), /<html lang="en" dir="ltr">/);
  const arabic = await fetch(base + "/ar/");
  assert.match(await arabic.text(), /<html lang="ar" dir="rtl">/);
  const regional = await fetch(base + "/pt-BR/");
  const page = await regional.text();
  assert.match(page, /<html lang="pt-BR" dir="ltr">/);
  assert.match(page, /<h1>Entrar<\/h1>/);
  assert.match(page, /SignWriting Login/);
  assert.match(page, /href="\/pt-BR\/forgot-password">Esqueceu a senha\?/);
  assert.doesNotMatch(page, /href="[^"]*\/(form|location|map|directory)\b/);
  assert.match(page, /href="\/pt-BR\/signup">Criar conta/);
  const discovery = await fetch(base + "/.well-known/openid-configuration");
  assert.equal(discovery.status, 404);
  assert.equal(new URL(discovery.url).pathname, "/.well-known/openid-configuration");
});

test("the Arabic form validates and requires a token bound to the browser cookie", async (t) => {
  const server = startLogin(0);
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/ar/form`;

  const form = await fetch(url);
  assert.equal(form.status, 200);
  const setCookie = form.headers.get("set-cookie");
  assert.ok(setCookie);
  assert.match(setCookie, /HttpOnly; SameSite=Strict/i);
  const cookie = setCookie.split(";")[0];
  const token = (await form.text()).match(/name="csrf" value="([^"]+)"/)?.[1];
  assert.ok(token);

  function submit(fields: string[][], browserCookie = cookie) {
    return fetch(url, {
      method: "POST",
      headers: { cookie: browserCookie },
      body: new URLSearchParams(fields),
    });
  }

  const validFields = [["csrf", token], ["displayName", "اسم تجريبي"]];
  for (const rejected of [
    await submit([["displayName", "اسم تجريبي"]]),
    await submit(validFields, ""),
    await submit([["csrf", "wrong"], ["displayName", "اسم تجريبي"]]),
  ]) {
    assert.equal(rejected.status, 403);
    assert.match(await rejected.text(), /افتح النموذج مجددًا/);
  }

  const invalid = await submit([["csrf", token], ["displayName", "   "]]);
  assert.equal(invalid.status, 422);
  assert.match(await invalid.text(), /أدخل الاسم المعروض/);
  const tooLong = await submit([["csrf", token], ["displayName", "x".repeat(81)]]);
  assert.equal(tooLong.status, 422);
  assert.match(await tooLong.text(), /٨٠ حرفًا/);

  const oversized = await submit([["csrf", token], ["displayName", "x".repeat(5000)]]);
  assert.equal(oversized.status, 413);
  assert.match(await oversized.text(), /جرّب اسمًا أقصر/);

  const valid = await submit(validFields);
  assert.equal(valid.status, 200);
  assert.match(await valid.text(), /تم إرسال النموذج بنجاح/);
});

test("Orbit fits the approved phone, tablet and desktop widths and supports keyboard password reveal", async t => {
  const server = startLogin(0);
  t.after(() => server[Symbol.asyncDispose]());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${address.port}/en/`);
  await page.evaluate(() => document.fonts.ready);
  for (const [width, height, cardWidth] of [[390, 844, 351], [768, 1024, 440], [1440, 900, 440]]) {
    await page.setViewportSize({ width, height });
    const card = await page.getByRole("main").boundingBox();
    assert.ok(card);
    assert.equal(card.width, cardWidth);
    assert.equal(card.x, (width - cardWidth) / 2);
    assert.ok(card.y > 0 && card.y + card.height < height);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  assert.ok(await page.evaluate(() => [...document.fonts].some(font => font.family === "Manrope" && font.status === "loaded")));
  const password = page.getByLabel("Password", { exact: true });
  await password.fill("synthetic password");
  await password.press("Tab");
  assert.equal(await page.locator(":focus").getAttribute("aria-label"), "Show password");
  await page.keyboard.press("Space");
  assert.equal(await password.getAttribute("type"), "text");
  await page.getByRole("button", { name: "Hide password" }).press("Enter");
  assert.equal(await password.getAttribute("type"), "password");
  assert.equal(await password.inputValue(), "synthetic password");
});

test("unavailable and oversized Arabic sign-in responses offer a private retry", async t => {
  const server = startLogin(0, { host: "/nonexistent-login-test-socket" });
  t.after(() => server[Symbol.asyncDispose]());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/ar/login?task=profile`;
  const form = await fetch(url);
  const cookie = form.headers.getSetCookie()[0].split(";")[0];
  const csrf = (await form.text()).match(/name="csrf" value="([^"]+)"/)![1];
  for (const oversized of [false, true]) {
    const retry = await fetch(url, {
      method: "POST", headers: { cookie },
      body: new URLSearchParams({ csrf, email: "retry@example.test", password: "synthetic-secret".repeat(oversized ? 400 : 1) }),
    });
    assert.equal(retry.status, oversized ? 413 : 503);
    assert.match(retry.headers.get("cache-control")!, /no-store/);
    const html = await retry.text();
    assert.match(html, /role="alert"/);
    assert.match(html, oversized ? /كبيرة جدًا/ : /غير متاحة مؤقتًا/);
    assert.match(html, /action="\/ar\/login\?task=profile"/);
    assert.doesNotMatch(html, /synthetic-secret|nonexistent-login/);
    if (!oversized) assert.match(html, /value="retry@example.test"/);
  }
});

test("Orbit and standard pages link to both public favicons", async () => {
  await using server = startLogin(0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  const svg = await fetch(base + "/favicon.svg", { redirect: "error" });
  assert.equal(svg.status, 200);
  assert.match(svg.headers.get("content-type") ?? "", /^image\/svg\+xml(?:;|$)/);
  assert.equal(svg.headers.get("cache-control"), "public, max-age=0");
  assert.match(await svg.text(), /^<svg\b[^>]*xmlns="http:\/\/www.w3.org\/2000\/svg"/);

  const ico = await fetch(base + "/favicon.ico", { redirect: "error" });
  assert.equal(ico.status, 200);
  assert.equal(ico.headers.get("content-type"), "image/x-icon");
  assert.equal(ico.headers.get("cache-control"), "public, max-age=0");
  const bytes = Buffer.from(await ico.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 6)], [0, 0, 1, 0, 2, 0]);
  const sizes = [6, 22].map(offset => [bytes[offset], bytes[offset + 1]]);
  assert.deepEqual(sizes.sort(), [[16, 16], [32, 32]]);

  for (const path of ["/en/", "/ar/form"]) {
    const html = await (await fetch(base + path)).text();
    assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="/favicon.svg">'));
    assert.ok(html.includes('<link rel="icon" href="/favicon.ico" sizes="32x32">'));
  }
});

test("Orbit keeps the language list on screen and localized actions readable at narrow widths", async t => {
  const server = startLogin(0);
  t.after(() => server[Symbol.asyncDispose]());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false });
  for (const [locale, forgot, reset, submit, note] of [
    ["en", "Forgot password?", "Send reset link", "Submit recovery request", "An operator will email this address after review."],
    ["ar", "هل نسيت كلمة المرور؟", "إرسال رابط إعادة التعيين", "إرسال طلب الاسترداد", "سيراسلك المشغّل على هذا البريد بعد المراجعة."],
    ...["pt", "pt-BR"].map(code => [code, "Esqueceu a senha?", "Enviar link de redefinição",
      "Enviar pedido de recuperação", "Um operador enviará um e-mail após a análise."]),
  ]) {
    const base = `http://127.0.0.1:${address.port}/${locale}`;
    await page.goto(base + "/login");
    assert.equal(await page.getByRole("link", { name: forgot }).getAttribute("href"), "/" + locale + "/forgot-password");
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      const [first, second] = await page.locator("main nav a").evaluateAll(links => links.map(link => link.getBoundingClientRect()));
      assert.ok(first.height >= 44 && second.top >= first.bottom && second.height >= 44);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
    for (const [path, label] of [["forgot-password", reset], ["recovery-review", submit]]) {
      await page.goto(base + "/" + path);
      await page.evaluate(() => document.fonts.ready);
      const button = page.getByRole("button", { name: label, exact: true });
      assert.ok(await button.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().height <= parseFloat(getComputedStyle(el).lineHeight);
      }));
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const hint = page.locator("#review-next");
    assert.equal(await page.locator("#contact-email").getAttribute("aria-describedby"), "review-next");
    assert.equal(await hint.innerText(), note);
    assert.ok(await hint.evaluate(el => el.getBoundingClientRect().height <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight))));
    for (const path of ["recovery-review", "signup"]) {
      await page.goto(base + "/" + path);
      const summary = page.locator("body > details summary");
      await summary.press("Enter");
      const toggle = (await summary.boundingBox())!;
      const menu = (await page.locator("body > details ul").boundingBox())!;
      assert.ok(toggle.y < (await page.locator(".brand").boundingBox())!.y);
      assert.ok(menu.y >= toggle.y + toggle.height && menu.y + menu.height <= 844);
      assert.ok(menu.x >= 0 && menu.x + menu.width <= 390);
      assert.ok(locale === "ar" ? toggle.x < 40 : toggle.x + toggle.width > 350);
      const alignments = await page.locator("body > details li a").evaluateAll(links =>
        links.map(link => getComputedStyle(link).textAlign));
      assert.deepEqual(alignments, Array(4).fill(locale === "ar" ? "right" : "left"));
    }
  }
});
