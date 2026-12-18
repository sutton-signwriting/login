import { createHmac, createPrivateKey, timingSafeEqual } from "node:crypto";
import { calculateJwkThumbprint, SignJWT } from "jose";
import type { JWK } from "oidc-provider";
import type { Pool } from "pg";
import { stagingOrigin, stagingPartnerOrigin } from "./staging.js";

interface Delivery {
  claim_id: string;
  account_id: string;
  source: string;
  legacy_username: string;
}

function pairedOrigin(issuer: string, site: string, origin: string) {
  if (issuer === stagingOrigin && site === "test.signpuddle.org") return stagingPartnerOrigin(site);
  if (issuer === "https://login.signwriting.org" && site === "www.signpuddle.org") return "https://www.signpuddle.org";
  // Isolated synthetic issuers and receivers must both stay on loopback.
  if (site === "signpuddle.example.test" && new URL(issuer).hostname === "127.0.0.1" &&
      new URL(origin).hostname === "127.0.0.3") return origin;
}

export function claimDelivery(pool: Pool, issuer: string, jwk: JWK,
  client: { id: string; secret: string; site: string; redirectUri: string; postLogoutUri: string }) {
  const origin = new URL(client.redirectUri).origin;
  if (pairedOrigin(issuer, client.site, origin) !== origin || new URL(client.postLogoutUri).origin !== origin) {
    throw Error("Invalid SignPuddle pairing.");
  }
  const endpoint = origin + "/account-claims";
  const key = createPrivateKey({ format: "jwk", key: { ...jwk } });
  // Match oidc-provider's published key ID even when two rotation keys overlap.
  const kid = jwk.kid ?? calculateJwkThumbprint({ kty: "RSA", e: jwk.e, n: jwk.n });
  return async () => {
    // Lease committed work before network I/O. Another worker can pick it up after a crash.
    const { rows: [claim] } = await pool.query<Delivery>(`
      WITH due AS (
        SELECT claim_id FROM legacy_claim_deliveries
        WHERE issuer = $1 AND acknowledged_at IS NULL AND next_attempt <= now()
        ORDER BY next_attempt LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE legacy_claim_deliveries d SET next_attempt = now() + interval '1 minute'
      FROM due, legacy_identities i WHERE d.claim_id = due.claim_id
        AND (i.source, i.legacy_username) = (d.source, d.legacy_username)
      RETURNING d.claim_id, i.account_id, d.source, d.legacy_username`, [issuer]);
    if (!claim) return;

    const { account_id, claim_id, source, legacy_username } = claim;
    const issued = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ claim_id, source, legacy_username, client_id: client.id })
      .setProtectedHeader({ alg: "RS256", typ: "account-claim+jwt", kid: await kid })
      .setIssuer(issuer).setSubject(account_id).setAudience(endpoint)
      .setIssuedAt(issued).setExpirationTime(issued + 60).sign(key);
    const response = await fetch(endpoint, {
      method: "POST", headers: { "Content-Type": "application/jwt" }, body: token,
      redirect: "error", signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    const receipt = Buffer.from(response.headers.get("SignPuddle-Claim-Receipt") ?? "");
    const expected = Buffer.from(createHmac("sha256", client.secret)
      .update("account-claim-accepted:" + token).digest("base64url"));
    if (response.status !== 204 || receipt.length !== expected.length || !timingSafeEqual(receipt, expected)) return;
    await pool.query(`UPDATE legacy_claim_deliveries SET acknowledged_at = now()
      WHERE claim_id = $1 AND acknowledged_at IS NULL`, [claim_id]);
  };
}
