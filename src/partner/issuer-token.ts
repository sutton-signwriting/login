import { createRemoteJWKSet, customFetch, errors, jwtVerify, type JWTVerifyOptions } from "jose";
import * as oidc from "openid-client";

// Resolve keys only from the trusted registration's discovery document.
export function createIssuerTokenVerifier(config: oidc.Configuration, options: JWTVerifyOptions) {
  const { issuer, jwks_uri } = config.serverMetadata();
  const request = config[oidc.customFetch];
  const keys = createRemoteJWKSet(new URL(jwks_uri!), request && {
    [customFetch]: (url, init) => request(url, { ...init, headers: Object.fromEntries(init.headers), body: undefined }),
  });
  return async (token: unknown) => {
    if (typeof token !== "string") return;
    try {
      return (await jwtVerify(token, keys, { ...options, issuer, algorithms: ["RS256"] })).payload;
    } catch (error) {
      if (!(error instanceof errors.JOSEError) || error.code === "ERR_JOSE_GENERIC" ||
          error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid || error instanceof errors.JWKInvalid) throw error;
    }
  };
}
