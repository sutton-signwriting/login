import { createIssuerTokenVerifier } from "./issuer-token.js";
import type * as oidc from "openid-client";
import type { Pool } from "pg";

const event = "http://schemas.openid.net/event/backchannel-logout";

// Mount behind a form-encoded POST endpoint for this trusted registration.
export function partnerLogout(config: oidc.Configuration, pool: Pool) {
  const { issuer } = config.serverMetadata();
  const audience = config.clientMetadata().client_id;
  const verify = createIssuerTokenVerifier(config, {
    audience, typ: "logout+jwt", maxTokenAge: "2 minutes",
    requiredClaims: ["exp", "iat", "jti", "events", "sid", "sub"],
  });
  return async (token: unknown) => {
    const claims = await verify(token);
    if (!claims) return 400;
    const events = claims.events;
    if (!events || typeof events !== "object" || !(event in events) ||
        !events[event] || typeof events[event] !== "object" || Array.isArray(events[event]) ||
        "nonce" in claims || ![claims.sid, claims.sub, claims.jti].every(v => typeof v === "string" && v.length)) return 400;
    await pool.query("SELECT end_partner_sessions($1, $2, $3, $4)", [issuer, audience, claims.sub, claims.sid]);
    return 200;
  };
}
