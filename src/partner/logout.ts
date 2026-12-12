import { createRemoteJWKSet, customFetch, errors, jwtVerify } from "jose";
import * as oidc from "openid-client";
import type { Pool } from "pg";

const event = "http://schemas.openid.net/event/backchannel-logout";

// Mount behind a form-encoded POST endpoint for this trusted registration.
export function partnerLogout(config: oidc.Configuration, pool: Pool) {
  const { issuer, jwks_uri } = config.serverMetadata();
  const audience = config.clientMetadata().client_id;
  const request = config[oidc.customFetch];
  const keys = createRemoteJWKSet(new URL(jwks_uri!), request && {
    [customFetch]: (url, init) => request(url, { ...init, headers: Object.fromEntries(init.headers), body: undefined }),
  });
  return async (token: unknown) => {
    if (typeof token !== "string") return 400;
    let claims;
    try {
      ({ payload: claims } = await jwtVerify(token, keys, {
        issuer, audience, algorithms: ["RS256"], typ: "logout+jwt", maxTokenAge: "2 minutes",
        requiredClaims: ["exp", "iat", "jti", "events", "sid", "sub"],
      }));
    } catch (error) {
      if (!(error instanceof errors.JOSEError) || error.code === "ERR_JOSE_GENERIC" ||
          error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid || error instanceof errors.JWKInvalid) throw error;
      return 400;
    }
    const events = claims.events;
    if (!events || typeof events !== "object" || !(event in events) ||
        !events[event] || typeof events[event] !== "object" || Array.isArray(events[event]) ||
        "nonce" in claims || ![claims.sid, claims.sub, claims.jti].every(v => typeof v === "string" && v.length)) return 400;
    await pool.query(`DELETE FROM partner_sessions WHERE state->>'issuer' = $1 AND state->>'clientId' = $2
      AND state->>'sub' = $3 AND state->>'sid' = $4`, [issuer, audience, claims.sub, claims.sid]);
    return 200;
  };
}
