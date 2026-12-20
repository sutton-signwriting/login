import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { readFile } from "node:fs/promises";
import type { TestContext } from "node:test";
import { Pool } from "pg";
import { startLogin } from "../../src/server.js";
import { importTestPlaces, testPostgres } from "./postgres.js";

export function deliveryHold() {
  const events = new EventEmitter();
  const started = once(events, "started", { signal: AbortSignal.timeout(5000) });
  const released = once(events, "released", { signal: AbortSignal.timeout(10000) });
  return {
    started, release: () => events.emit("released"),
    async wait() {
      events.emit("started");
      await released;
    },
  };
}

export async function accountFixture(t: TestContext, withPlaces = false,
  prepareWebRole?: (owner: Pool) => Promise<string>, database?: "login_test") {
  const { config, psql } = await testPostgres(t);
  if (database) {
    psql(["-c", "CREATE DATABASE login_test"]);
    config.database = database;
  }
  const pool = new Pool(config);
  await pool.query(await readFile("db/accounts.sql", "utf8"));
  if (withPlaces) importTestPlaces(config);
  const mailbox: { to: string; text: string }[] = [];
  const delivery = new EventEmitter();
  let mailError: Error | undefined;
  const holds: (() => Promise<void>)[] = [];
  let time = Date.parse("2026-12-12T12:00:00Z");
  const webConfig = prepareWebRole ? { ...config, user: await prepareWebRole(pool) } : config;
  const server = startLogin(0, webConfig, {
    origin: "https://login.example.test", now: () => new Date(time),
    sendMail: async (message) => {
      const hold = holds.shift();
      if (hold) await hold();
      if (mailError) {
        delivery.emit("unavailable");
        throw mailError;
      }
      mailbox.push(message);
      delivery.emit("mail");
    },
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const form = await fetch(origin + "/en/signup", { headers: { "X-Forwarded-Proto": "https" } });
  const cookie = form.headers.getSetCookie()[0].split(";")[0];
  const csrf = (await form.text()).match(/name="csrf" value="([^"]+)"/)![1];
  function post(path: string, fields: Record<string, string>, ip = "192.0.2.1", session = "") {
    return fetch(origin + "/en/" + path, {
      method: "POST", headers: { cookie: [cookie, session].filter(Boolean).join("; "), "X-Forwarded-For": ip, "X-Forwarded-Proto": "https" }, redirect: "manual",
      body: new URLSearchParams({ csrf, ...fields }),
    });
  }
  function signup(email: string, password = "synthetic registration password", ip?: string) {
    return post("signup", { email, password, confirmation: password }, ip);
  }
  async function startRegistration(email: string, password?: string) {
    const response = await signup(email, password);
    assert.equal(response.status, 303);
    const registration = response.headers.getSetCookie()[0].split(";")[0];
    const code = registrationCode(mailbox.at(-1)!);
    const submit = (fields: Record<string, string>, ip?: string) => post("verify", fields, ip, registration);
    return { response, registration, code, submit };
  }
  async function register(email: string, password: string) {
    const { registration, code } = await startRegistration(email, password);
    const result = await post("verify", { code }, undefined, registration);
    assert.equal(result.status, 303);
    return result.headers.getSetCookie()[0].split(";")[0];
  }
  return {
    config, psql, pool, mailbox, origin, post, signup, startRegistration, register, advance(ms: number) { time += ms; },
    setMailAvailable(value: boolean, error = new Error("Synthetic mail outage")) { mailError = value ? undefined : error; },
    holdNextDelivery() {
      const hold = deliveryHold();
      holds.push(hold.wait);
      return hold;
    },
    nextFailedDelivery() { return once(delivery, "unavailable", { signal: AbortSignal.timeout(5000) }); },
    async waitForMail(count: number) {
      const signal = AbortSignal.timeout(15_000);
      while (mailbox.length < count) await once(delivery, "mail", { signal });
    },
    async [Symbol.asyncDispose]() {
      // Chromium can leave an unused preconnection open until browser teardown.
      const closing = server[Symbol.asyncDispose]();
      server.closeAllConnections();
      await closing;
      await pool.end();
    },
  };
}

export function passwordProof(html: string) {
  const proof = html.match(/name="proof" value="([^"]+)"/);
  assert.ok(proof);
  return proof[1];
}

export function registrationCode(message: { text: string }) {
  const digits = message.text.match(/\b[0-9]{6}\b/g);
  assert.equal(digits?.length, 1);
  return digits[0];
}

export function verificationLink(message: { text: string }) {
  return new URL(message.text.match(/https:\/\/\S+/)![0]);
}

export async function prepareLegacyWebRole(pool: Pool) {
  await pool.query(`
    CREATE ROLE login_web LOGIN;
    GRANT SELECT, INSERT, UPDATE, DELETE ON global_accounts, account_passwords, account_sessions,
      pending_registrations, account_attempts, account_recovery_tokens TO login_web;
  `);
  await grantLegacyPermissions(pool);
  return "login_web";
}

// Exercise the column-level privileges documented for a non-owner runtime role.
export async function grantLegacyPermissions(owner: Pool) {
  await owner.query(`
    GRANT SELECT ON handle_reconciliation, historical_handle_names, historical_handle_collisions TO login_web;
    REVOKE ALL ON legacy_claim_accounts, legacy_recovery_tokens, legacy_identities,
      legacy_claim_requests, legacy_review_audit FROM login_web;
    GRANT SELECT (source, legacy_username, password_md5, recovery_mailbox), UPDATE (password_md5)
      ON legacy_claim_accounts TO login_web;
    GRANT SELECT, INSERT, DELETE, UPDATE (token_hash, recipient, evidence, expires_at) ON legacy_recovery_tokens TO login_web;
    GRANT SELECT, INSERT, DELETE ON legacy_email_selections, legacy_email_declines TO login_web;
    GRANT SELECT, INSERT, DELETE, UPDATE (expires_at) ON legacy_password_proofs TO login_web;
    GRANT SELECT, INSERT ON legacy_identities TO login_web;
    GRANT SELECT, INSERT (issuer, source, legacy_username) ON legacy_claim_deliveries TO login_web;
    GRANT SELECT, INSERT, DELETE, UPDATE (revision, evidence, manual_assistance, question, replies) ON legacy_claim_requests TO login_web;
    GRANT SELECT, INSERT ON legacy_review_audit TO login_web;
  `);
}

export async function grantDirectoryPermissions(owner: Pool) {
  await owner.query(`
    REVOKE ALL ON directory_entries, directory_reviews, directory_publications, public_directory_entries FROM login_web;
    GRANT SELECT ON directory_entries, public_directory_entries TO login_web;
    GRANT INSERT (entry_id, submitter_id, name, category, country, region, description, website, evidence),
      UPDATE (name, category, country, region, description, website, evidence, status, revision)
      ON directory_entries TO login_web;
    GRANT SELECT, INSERT ON directory_reviews TO login_web;
    GRANT SELECT, INSERT, UPDATE (name, category, country, region, description, website)
      ON directory_publications TO login_web;
  `);
}
