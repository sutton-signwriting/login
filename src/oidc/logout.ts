import { AsyncLocalStorage } from "node:async_hooks";
import { decodeJwt } from "jose";
import type Provider from "oidc-provider";
import type { Pool } from "pg";
import { tokenDatabase } from "./token-transaction.js";

interface Delivery {
  event_id: string;
  client_id: string;
  subject: string;
  sid: string;
  attempts: number;
  interrupted: boolean;
}

class DeliveryFailure extends Error {
  constructor(readonly category: string, readonly retry: boolean) { super(category); }
}

export class LogoutDeliveries {
  private readonly sending = new AsyncLocalStorage<boolean>();
  constructor(private readonly pool: Pool, private readonly destinations: Map<string, string>) {}

  // oidc-provider calls this transport while processing end-session. Commit the target
  // locally so the native handler never waits on a partner's HTTP server.
  readonly fetch: typeof fetch = async (input, init) => {
    if (!(init?.body instanceof URLSearchParams) || !init.body.has("logout_token")) return fetch(input, init);
    const { aud, sub, sid } = decodeJwt(init.body.get("logout_token")!);
    if (typeof aud !== "string" || this.destinations.get(aud) !== input ||
        typeof sub !== "string" || typeof sid !== "string") throw Error("Invalid provider logout destination");
    if (!this.sending.getStore()) {
      await tokenDatabase(this.pool).query("SELECT end_oidc_partner_session($1, $2, $3)", [aud, sub, sid]);
      return new Response(null, { status: 204 });
    }
    // Only this statically registered loopback POST uses the ordinary dispatcher.
    // Never follow a redirect with a logout token.
    const signal = AbortSignal.timeout(2500);
    let response;
    try {
      response = await fetch(input, { method: "POST", headers: init.headers, body: init.body, redirect: "manual", signal });
    } catch {
      throw new DeliveryFailure(signal.aborted ? "timeout" : "connection", true);
    }
    await response.body?.cancel();
    const { status } = response;
    if (status === 200 || status === 204) return new Response(null, { status });
    if (status >= 500) throw new DeliveryFailure("server", status !== 501 && status !== 505);
    if (status === 408) throw new DeliveryFailure("timeout", true);
    throw new DeliveryFailure("rejected", false);
  };

  async deliver(provider: Provider) {
    // Reserve the attempt before I/O. An interrupted worker consumes its attempt,
    // and a later worker can take over when its lease expires.
    const { rows } = await this.pool.query<Delivery>(`
      WITH due AS (
        SELECT event_id, attempts = 3 AS interrupted FROM oidc_logout_deliveries WHERE next_attempt <= $1
        ORDER BY next_attempt LIMIT 32 FOR UPDATE SKIP LOCKED
      ) UPDATE oidc_logout_deliveries d SET attempts = LEAST(attempts + 1, 3),
        next_attempt = $1::timestamptz + interval '30 seconds'
        FROM due WHERE d.event_id = due.event_id RETURNING d.*, due.interrupted`, [new Date()]);
    await Promise.all(rows.map(row => this.attempt(provider, row)));
  }

  private async attempt(provider: Provider, row: Delivery) {
    const { event_id, client_id, subject, sid, attempts } = row;
    let failure;
    try {
      if (row.interrupted) throw new DeliveryFailure("interrupted", false);
      const client = await provider.Client.find(client_id);
      if (!client?.backchannelLogoutUri) throw new DeliveryFailure("unregistered", false);
      // oidc-provider exposes the native method at runtime; its declaration omits it.
      const native = client as typeof client & { backchannelLogout(sub: string, sid: string): Promise<void> };
      await this.sending.run(true, () => native.backchannelLogout(subject, sid));
    } catch (error) {
      failure = error instanceof DeliveryFailure ? error : new DeliveryFailure("provider", false);
    }
    if (!failure) {
      await this.pool.query("DELETE FROM oidc_logout_deliveries WHERE event_id = $1 AND attempts = $2", [event_id, attempts]);
    } else if (failure.retry && attempts < 3) {
      const delay = attempts === 1 ? 1000 : 5000;
      await this.pool.query("UPDATE oidc_logout_deliveries SET next_attempt = $3 WHERE event_id = $1 AND attempts = $2",
        [event_id, attempts, new Date(Date.now() + delay)]);
    } else {
      await this.pool.query(`WITH finished AS (
        DELETE FROM oidc_logout_deliveries WHERE event_id = $1 AND attempts = $2 RETURNING event_id, client_id, attempts
      ) INSERT INTO oidc_logout_audit (event_id, client_id, attempts, recorded_at, failure_category)
        SELECT event_id, client_id, attempts, $3, $4 FROM finished`, [event_id, attempts, new Date(), failure.category]);
    }
  }
}
