import type { Database } from "./database.js";
import { countryCodePattern, subdivisionCodePattern } from "./places/reference.js";

export const roles = ["view", "add", "edit", "manage", "admin"] as const;
export type SiteRole = typeof roles[number];
export type Geography =
  | { scope: "global" }
  | { scope: "country"; country: string }
  | { scope: "region"; country: string; region: string };
export type SiteGrant = Geography & { site: string; role: SiteRole };

export function isRegisteredSite(site: unknown): site is string {
  return typeof site === "string" && site.length > 0 && site === site.trim() && site !== "*";
}

export function isSiteGrant(value: unknown): value is SiteGrant {
  if (!value || typeof value !== "object") return false;
  const grant = value as Record<string, unknown>;
  if (typeof grant.site !== "string" || !roles.some(role => grant.role === role)) return false;
  if (grant.scope === "global") return grant.country === undefined && grant.region === undefined;
  if (typeof grant.country !== "string" || !countryCodePattern.test(grant.country)) return false;
  if (grant.scope === "country") return grant.region === undefined;
  return grant.scope === "region" && typeof grant.region === "string" && subdivisionCodePattern.test(grant.region)
    && grant.region.startsWith(grant.country + "-");
}

export function covers(grant: SiteGrant, role: SiteRole, resource: Geography) {
  return grant.role === role && coversGeography(grant, resource);
}

export function coversGeography(grant: Geography, resource: Geography) {
  if (grant.scope === "global") return true;
  if (resource.scope === "global" || grant.country !== resource.country) return false;
  return grant.scope === "country" || (resource.scope === "region" && grant.region === resource.region);
}

export async function grantsForSite(db: Database, account: string, site: string): Promise<SiteGrant[]> {
  const { rows } = await db.query(`SELECT scope, site, role, country, region FROM site_grants
    WHERE account_id = $1 AND site IN ('*', $2)`, [account, site]);
  return rows.map(({ scope, site, role, country, region }) => ({
    scope, site, role, ...(country && { country }), ...(region && { region }),
  }));
}
