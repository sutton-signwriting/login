import assert from "node:assert/strict";
import { test } from "node:test";
import { Pool } from "pg";
import { MailDeliveryError, sendTransactionalMail } from "../src/accounts/mail.js";
import { EmailChangeNotices } from "../src/accounts/email-change-notices.js";
import { accountFixture, deliveryHold } from "./support/accounts.js";
import { testPostgres } from "./support/postgres.js";

test("Resend failures expose retry metadata, log only status and type and never gate the next send", async t => {
  const env = process.env;
  process.env = { ...env, RESEND_API_KEY: "synthetic-key", LOGIN_MAIL_FROM: "sender@example.test" };
  t.after(() => { process.env = env; });
  const message = { to: "recipient@example.test", subject: "private subject", text: "private code 123456" };
  const now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, "now", () => now);
  const log = t.mock.method(console, "error", () => {});
  let response: Response;
  const request = t.mock.method(globalThis, "fetch", async () => response);
  for (const [status, name, retry, expected, quota] of [
    [429, "daily_quota_exceeded", "9000", 9000, true],
    [429, "monthly_quota_exceeded", null, undefined, true],
    [429, "rate_limit_exceeded", new Date(now + 75000).toUTCString(), 75, false],
    [503, "application_error", "-1", undefined, false],
    [503, "service_unavailable", "120", 120, false],
    [302, undefined, "90", 90, false],
    [502, undefined, "60", 60, false],
    [500, message.to, null, undefined, false],
  ] as const) {
    const body = name ? JSON.stringify({ name, message: JSON.stringify(message) }) : message.text;
    response = new Response(body, { status, headers: retry ? { "Retry-After": retry } : {} });
    await assert.rejects(sendTransactionalMail(message), error => {
      assert.ok(error instanceof MailDeliveryError);
      assert.equal(error.status, status);
      assert.equal(error.errorName, name);
      assert.equal(error.retryAfterSeconds, expected);
      assert.equal(error.quotaExceeded, quota);
      return true;
    });
    assert.deepEqual(log.mock.calls.at(-1)?.arguments, ["Resend", status, name && name !== message.to ? name : "unknown"]);
  }
  response = new Response("{}");
  await sendTransactionalMail(message);
  assert.equal(request.mock.callCount(), 9);
  assert.equal(request.mock.calls[0].arguments[1]?.redirect, "manual");
  assert.equal(log.mock.callCount(), 8);
});

test("quota failures return retryable forms without issuing cookies, queuing mail or leaving unusable proofs", async t => {
  await using f = await accountFixture(t);
  const email = "owner@example.test";
  const password = "synthetic test password";
  const session = await f.register(email, password);
  const pending = await f.startRegistration("pending@example.test");
  await f.pool.query(`INSERT INTO legacy_claim_accounts (source, legacy_username, recovery_email)
    VALUES ('sp20', 'Writer', 'legacy@example.test')`);
  f.setMailAvailable(false, new MailDeliveryError(429, "daily_quota_exceeded", 86400));
  async function unavailable(response: Response) {
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("set-cookie"), null);
    const html = await response.text();
    assert.match(html, /We couldn’t send the email right now\. Please try again later\./);
    assert.doesNotMatch(html, /role="status"|daily_quota|Check your email|code sent to|Pending email|legacy@example|synthetic test password/);
  }
  await unavailable(await f.signup("new@example.test"));
  await unavailable(await pending.submit({ action: "resend" }));
  await unavailable(await pending.submit({ action: "change", email: "corrected@example.test" }));
  await unavailable(await f.post("forgot-password", { email }));
  await unavailable(await f.post("change-email", { email: "next@example.test", password }, undefined, session));
  await unavailable(await f.post("recover-signpuddle", { legacyUsername: "Writer" }, undefined, session));
  assert.equal(f.mailbox.length, 2);
  for (const table of ["account_recovery_tokens", "legacy_recovery_tokens", "email_change_notices"]) {
    assert.equal((await f.pool.query("SELECT 1 FROM " + table)).rowCount, 0);
  }
  assert.equal((await f.pool.query("SELECT 1 FROM pending_registrations")).rowCount, 1);
  assert.equal((await pending.submit({ code: pending.code })).status, 303);
  f.setMailAvailable(true);
  assert.equal((await f.post("forgot-password", { email })).status, 200);
  assert.equal(f.mailbox.length, 3);
});

test("overlapping failed corrections preserve the last delivered registration code", async t => {
  await using f = await accountFixture(t);
  const pending = await f.startRegistration("first@example.test");
  f.setMailAvailable(false);
  const first = f.holdNextDelivery();
  const second = f.holdNextDelivery();
  const a = pending.submit({ action: "change", email: "a@example.test" });
  await first.started;
  const b = pending.submit({ action: "change", email: "b@example.test" });
  await second.started;
  first.release();
  assert.equal((await a).status, 503);
  second.release();
  assert.equal((await b).status, 503);
  assert.equal((await pending.submit({ code: pending.code })).status, 303);
  assert.deepEqual((await f.pool.query("SELECT verified_email FROM global_accounts")).rows, [{ verified_email: "first@example.test" }]);
});

test("a session revoked during email delivery cannot read address details", async t => {
  await using f = await accountFixture(t);
  const password = "synthetic test password";
  const session = await f.register("owner@example.test", password);
  const hold = f.holdNextDelivery();
  const change = f.post("change-email", { email: "new@example.test", password }, undefined, session);
  await hold.started;
  await f.post("logout", {}, undefined, session);
  hold.release();
  const response = await change;
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/en/login?task=change-email");
  assert.doesNotMatch(await response.text(), /@example/);
});

test("notice retries respect leases, backoff, provider delays and the 48-hour deadline", async t => {
  const { config, psql } = await testPostgres(t);
  const pool = new Pool({ ...config, idleTimeoutMillis: 100 });
  t.after(() => pool.end());
  psql(["-c", `CREATE TABLE email_change_notices (
    notice_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), recipient text, subject text, body text,
    next_attempt timestamptz NOT NULL DEFAULT now())`]);
  psql(["-f", "db/accounts.sql"]);
  psql(["-f", "db/accounts.sql"]);
  const log = t.mock.method(console, "error", () => {});
  const minute = 60000;
  const start = Date.UTC(2026, 11, 1);
  const deadline = start + 48 * 60 * minute;
  let time = start;
  const now = () => new Date(time);
  const insert = () => pool.query(`INSERT INTO email_change_notices (recipient, subject, body, created_at, next_attempt)
    VALUES ('owner@example.test', 'secret', 'private', $1, $1)`, [new Date(start)]);
  await insert();
  let failure: Error = new Error("network failure");
  let attempts = 0;
  const worker = new EmailChangeNotices(pool, async () => {
    attempts++;
    throw failure;
  }, now);
  async function checkDelay(minutes: number) {
    const before = attempts;
    await Promise.all([worker.deliver(), worker.deliver()]);
    assert.equal(attempts, before + 1);
    time += minutes * minute;
    const result = await pool.query("SELECT next_attempt, attempts FROM email_change_notices");
    assert.deepEqual(result.rows, [{ next_attempt: now(), attempts }]);
    time--;
    await worker.deliver();
    assert.equal(attempts, before + 1);
    time++;
  }
  for (const delay of [1, 5, 15, 60, 240, 240]) await checkDelay(delay);
  failure = new MailDeliveryError(429, "rate_limit_exceeded", 1);
  await checkDelay(240);
  failure = new MailDeliveryError(503, undefined, 300 * 60);
  await checkDelay(300);
  failure = new MailDeliveryError(429, "monthly_quota_exceeded", 86400 * 3);
  await checkDelay((deadline - time) / minute);
  await worker.deliver();
  assert.equal(attempts, 9);
  assert.equal((await pool.query("SELECT 1 FROM email_change_notices")).rowCount, 0);
  time = start;
  attempts = 0;
  await insert();
  failure = new MailDeliveryError(429, "daily_quota_exceeded");
  await checkDelay(120);
  failure = new MailDeliveryError(429, "monthly_quota_exceeded", 9000);
  await checkDelay(150);
  const slow = new EmailChangeNotices(pool, async () => {
    time = deadline;
    throw new Error("private");
  }, now);
  await slow.deliver();
  assert.equal((await pool.query("SELECT 1 FROM email_change_notices")).rowCount, 0);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), Array(2).fill(["Email change notice expired after 48 hours."]));
});

test("a stale worker cannot delete or reschedule a notice after its lease is reclaimed", async t => {
  const { config, psql } = await testPostgres(t);
  const pool = new Pool({ ...config, idleTimeoutMillis: 100 });
  t.after(() => pool.end());
  psql(["-f", "db/accounts.sql"]);
  let time = Date.UTC(2026, 11, 1);
  const now = () => new Date(time);
  const worker = new EmailChangeNotices(pool, async () => { throw new Error("network"); }, now);
  for (const succeeds of [true, false]) {
    const hold = deliveryHold();
    const slow = new EmailChangeNotices(pool, async () => {
      await hold.wait();
      if (!succeeds) throw new Error("late failure");
    }, now);
    await pool.query(`INSERT INTO email_change_notices (recipient, subject, body, created_at, next_attempt)
      VALUES ('owner@example.test', 'subject', 'body', $1, $1)`, [now()]);
    const stale = slow.deliver();
    await hold.started;
    time += 60_000;
    await worker.deliver();
    hold.release();
    await stale;
    assert.deepEqual((await pool.query("DELETE FROM email_change_notices RETURNING attempts, next_attempt")).rows,
      [{ attempts: 2, next_attempt: new Date(time + 5 * 60_000) }]);
  }
});
