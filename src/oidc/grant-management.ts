import type { AdminDestination } from "../web/admin-destinations.js";
import type Provider from "oidc-provider";
import { recentAuthenticationAge } from "./session-policy.js";

export const grantManagementClient = "login-grant-management";

export function grantManagementAuthorization(issuer: Provider, { locale, path }: AdminDestination) {
  const url = new URL(issuer.pathFor("authorization"), issuer.issuer);
  url.search = new URLSearchParams({
    client_id: grantManagementClient, redirect_uri: issuer.issuer + path,
    response_type: "none", scope: "openid", max_age: String(recentAuthenticationAge), ui_locales: locale,
  }).toString();
  return url.pathname + url.search;
}
