import * as oidc from "openid-client";
import { countryCodePattern, subdivisionCodePattern } from "../places/reference.js";

const roles = ["view", "add", "edit", "manage", "admin"] as const;
export type SiteRole = typeof roles[number];
export type Geography =
  | { scope: "global" }
  | { scope: "country"; country: string }
  | { scope: "region"; country: string; region: string };
export type SiteGrant = Geography & { site: string; role: SiteRole };

export function registeredSite(config: oidc.Configuration) {
  const site = config.clientMetadata().site;
  if (typeof site !== "string" || !site.trim() || site !== site.trim() || site === "*") {
    throw Error("Missing partner site registration");
  }
  return site;
}

function isSiteGrant(value: unknown): value is SiteGrant {
  if (!value || typeof value !== "object") return false;
  const grant = value as Record<string, unknown>;
  if (typeof grant.site !== "string" || !roles.some(role => grant.role === role)) return false;
  if (grant.scope === "global") return grant.country === undefined && grant.region === undefined;
  if (typeof grant.country !== "string" || !countryCodePattern.test(grant.country)) return false;
  if (grant.scope === "country") return grant.region === undefined;
  return grant.scope === "region" && typeof grant.region === "string" && subdivisionCodePattern.test(grant.region)
    && grant.region.startsWith(grant.country + "-");
}

export async function currentSiteGrants(config: oidc.Configuration, accessToken: string, sub: string) {
  const site = registeredSite(config);
  const { site_grants: grants } = await oidc.fetchUserInfo(config, accessToken, sub);
  if (!Array.isArray(grants) || !grants.every(isSiteGrant)) throw Error("Invalid site_grants in UserInfo");
  return grants.filter(grant => grant.site === "*" || grant.site === site);
}

export function covers(grant: SiteGrant, role: SiteRole, resource: Geography) {
  if (grant.role !== role) return false;
  if (grant.scope === "global") return true;
  if (resource.scope === "global" || grant.country !== resource.country) return false;
  return grant.scope === "country" || (resource.scope === "region" && grant.region === resource.region);
}
