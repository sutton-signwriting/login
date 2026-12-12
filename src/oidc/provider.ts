import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import Provider, { interactionPolicy, type JWK } from "oidc-provider";
import type { Pool } from "pg";
import type { Accounts } from "../accounts/accounts.js";
import { browserToken, sessionCookie } from "../web/form-protection.js";
import type { Profiles } from "../accounts/profiles.js";
import locales from "../web/locales.json" with { type: "json" };
import { pageContext, selectLocale, templates, uiLocaleCookie } from "../web/localization.js";
import { postgresAdapter } from "./adapter.js";

interface Registration {
  id: string;
  secret: string;
  site: string;
  redirectUri: string;
  postLogoutUri: string;
}

interface IssuerFile {
  jwks: { keys: JWK[] };
  cookieKeys: string[];
  clients: Registration[];
}

function readIssuerFile(path: string): IssuerFile {
  const fd = openSync(path, "r");
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600) throw Error("LOGIN_OIDC_FILE requires a mode-600 file.");
    const file: IssuerFile = JSON.parse(readFileSync(fd, "utf8"));
    if (!file.jwks?.keys?.length || !file.jwks.keys.every(key => key.kty === "RSA" && key.d && key.alg === "RS256")) {
      throw Error("Configure private RS256 signing keys.");
    }
    if (!Array.isArray(file.cookieKeys) || !file.cookieKeys.length ||
      !file.cookieKeys.every(key => typeof key === "string" && key.length >= 32)) throw Error("Configure issuer cookie keys.");
    for (const client of file.clients) {
      if (!client.id || !client.site || typeof client.secret !== "string" || client.secret.length < 32 ||
        ![client.redirectUri, client.postLogoutUri].every(uri => new URL(uri).protocol === "https:")) {
        throw Error("Invalid OIDC partner registration.");
      }
    }
    return file;
  } finally {
    closeSync(fd);
  }
}

export function createIssuer(origin: string, file: string, pool: Pool, accounts: Accounts, profiles: Profiles) {
  try {
    return configureIssuer(origin, readIssuerFile(file), pool, accounts, profiles);
  } catch {
    // Provider validation errors can include the entire private JWK as their cause.
    throw Error("Could not configure OIDC. Check LOGIN_OIDC_FILE permissions, keys and client registrations.");
  }
}

function configureIssuer(origin: string, { jwks, cookieKeys, clients }: IssuerFile,
  pool: Pool, accounts: Accounts, profiles: Profiles) {
  const policy = interactionPolicy.base();
  policy.get("login")!.checks.add(new interactionPolicy.Check("account_session", "Sign in again", async ctx => {
    if (!ctx.oidc.session?.accountId) return false; // The native no_session check handles this case.
    const token = browserToken(ctx.req, sessionCookie);
    return !token || await accounts.session(token) !== ctx.oidc.session.accountId;
  }));
  const provider = new Provider(origin, {
    jwks, adapter: name => postgresAdapter(pool, name),
    clients: clients.map(client => ({
      client_id: client.id, client_secret: client.secret, site: client.site,
      redirect_uris: [client.redirectUri], post_logout_redirect_uris: [client.postLogoutUri],
    })),
    extraClientMetadata: { properties: ["site"] },
    cookies: { keys: cookieKeys, long: { secure: true, signed: true }, short: { secure: true, signed: true } },
    clientAuthMethods: ["client_secret_basic"],
    responseTypes: ["code"],
    scopes: ["openid", "profile"],
    claims: { openid: ["sub"], profile: ["locale"] },
    async findAccount(_ctx, sub) {
      const profile = await profiles.get(sub);
      if (!profile) return undefined;
      return { accountId: sub, async claims() {
        return { sub, locale: profile.preferred_locale || locales.defaultLocale };
      } };
    },
    interactions: { policy, url(ctx, interaction) {
      const locale = selectLocale(ctx.cookies.get(uiLocaleCookie, { signed: false }) || interaction.params.ui_locales);
      return `/${locale.bcp47}/partner/${interaction.uid}`;
    } },
    pkce: { required: () => true },
    features: {
      rpInitiatedLogout: {
        enabled: true,
        logoutSource(ctx, form) {
          const locale = selectLocale(ctx.oidc.params?.ui_locales || ctx.cookies.get(uiLocaleCookie, { signed: false }));
          ctx.cookies.set(uiLocaleCookie, locale.bcp47, { signed: false, secure: true, httpOnly: true, sameSite: "lax" });
          const context = pageContext(locale);
          const url = new URL(ctx.href);
          const localeLinks = Object.fromEntries(context.locales.map(option => {
            url.searchParams.set("ui_locales", option.bcp47);
            return [option.bcp47, url.pathname + url.search];
          }));
          ctx.body = templates.render("provider-logout.njk", { ...context, title: context.messages.logout, form, localeLinks });
        },
        postLogoutSuccessSource(ctx) {
          const locale = selectLocale(ctx.cookies.get(uiLocaleCookie, { signed: false }));
          ctx.redirect("/" + locale.bcp47 + "/signed-out");
        },
      },
      devInteractions: { enabled: false },
      revocation: { enabled: true, allowedPolicy: (_ctx, client, token) => token.clientId === client.clientId },
      pushedAuthorizationRequests: { enabled: false }, resourceIndicators: { enabled: false }, dPoP: { enabled: false },
    },
    ttl: { AuthorizationCode: 60, Interaction: 600, AccessToken: 600, IdToken: 600, Session: 8 * 60 * 60, Grant: 8 * 60 * 60 },
  });
  // startLogin binds exclusively to the trusted IPv4 loopback proxy.
  provider.proxy = true;
  provider.use(async (ctx, next) => {
    await next();
    if (ctx.oidc?.route === "end_session_confirm" && ctx.status === 303 && ctx.oidc.params.logout) {
      const token = browserToken(ctx.req, sessionCookie);
      if (token) await accounts.signOut(token);
      ctx.cookies.set(sessionCookie, null, { secure: true, signed: false, path: "/" });
    }
  });
  return provider;
}
