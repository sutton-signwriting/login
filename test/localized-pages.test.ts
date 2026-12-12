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
  assert.match(page, /Bem-vindo ao SignWriting/);
  assert.match(page, /href="\/pt-BR\/form">Experimentar o formulário/);
  assert.match(page, /SignWriting Login/);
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
