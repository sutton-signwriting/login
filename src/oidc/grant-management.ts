import type Provider from "oidc-provider";
import { recentAuthenticationAge } from "./session-policy.js";

export const grantManagementClient = "login-grant-management";
export const grantManagementPath = "/admin/grants";

export function grantManagementAuthorization(issuer: Provider, base: string, locale: string) {
  const url = new URL(issuer.pathFor("authorization"), issuer.issuer);
  url.search = new URLSearchParams({
    client_id: grantManagementClient, redirect_uri: issuer.issuer + base + grantManagementPath,
    response_type: "none", scope: "openid", max_age: String(recentAuthenticationAge), ui_locales: locale,
  }).toString();
  return url.pathname + url.search;
}
