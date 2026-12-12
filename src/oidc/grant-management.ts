import type Provider from "oidc-provider";
import { recentAuthenticationAge } from "./session-policy.js";

export const grantManagementClient = "login-grant-management";
export const grantManagementPath = "/admin/grants";

export const directoryReviewPath = "/admin/directory";
export const legacyReviewPath = "/admin/legacy-claims";

export function grantManagementAuthorization(issuer: Provider, base: string, locale: string, path: string) {
  const url = new URL(issuer.pathFor("authorization"), issuer.issuer);
  url.search = new URLSearchParams({
    client_id: grantManagementClient, redirect_uri: issuer.issuer + base + path,
    response_type: "none", scope: "openid", max_age: String(recentAuthenticationAge), ui_locales: locale,
  }).toString();
  return url.pathname + url.search;
}
