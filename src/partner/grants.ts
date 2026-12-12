import * as oidc from "openid-client";
import { isRegisteredSite, isSiteGrant } from "../site-grants.js";

export class PartnerAuthorizationRequired extends Error {
  constructor(readonly issuer: string) {
    super("Authorize a new partner access token");
  }
}

export function isInvalidAccessToken(error: unknown) {
  return error instanceof oidc.WWWAuthenticateChallengeError && error.status === 401 &&
    error.cause.some(challenge => challenge.scheme === "bearer" && challenge.parameters.error === "invalid_token");
}

export function registeredSite(config: oidc.Configuration) {
  const site = config.clientMetadata().site;
  if (!isRegisteredSite(site)) {
    throw Error("Missing partner site registration");
  }
  return site;
}

export async function currentSiteGrants(config: oidc.Configuration, accessToken: string, sub: string) {
  const site = registeredSite(config);
  let profile: oidc.UserInfoResponse;
  try {
    profile = await oidc.fetchUserInfo(config, accessToken, sub);
  } catch (error) {
    if (isInvalidAccessToken(error)) throw new PartnerAuthorizationRequired(config.serverMetadata().issuer);
    throw error;
  }
  const grants = profile.site_grants;
  if (!Array.isArray(grants) || !grants.every(isSiteGrant)) throw Error("Invalid site_grants in UserInfo");
  return grants.filter(grant => grant.site === "*" || grant.site === site);
}
