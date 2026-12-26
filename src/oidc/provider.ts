import { claimDelivery } from "./claim-delivery.js";
import { entryContext } from "./signpuddle.js";
import { stagingHost, stagingPartnerOrigin } from "./staging.js";
import { randomBytes } from "node:crypto";
import Provider, { errors, interactionPolicy, type KoaContextWithOIDC, type JWK } from "oidc-provider";
import type { Pool } from "pg";
import type { Accounts } from "../accounts/accounts.js";
import { readPrivateJson } from "../private-json.js";
import { grantsForSite, isRegisteredSite } from "../site-grants.js";
import { browserToken, loginBinding, sessionCookie } from "../web/form-protection.js";
import type { Profiles } from "../accounts/profiles.js";
import locales from "../web/locales.json" with { type: "json" };
import { pageContext, selectLocale, templates, uiLocaleCookie } from "../web/localization.js";
import { defaultLimits, recentAuthenticationAge, rememberedLimits, rememberScope, sessionDeadline } from "./session-policy.js";
import { installTokenTransactions, tokenDatabase } from "./token-transaction.js";
import { LogoutDeliveries } from "./logout.js";
import { postgresAdapter } from "./adapter.js";
import { adminRedirectUris } from "../web/admin-destinations.js";
import { grantManagementClient } from "./grant-management.js";

function logoutSource(ctx: KoaContextWithOIDC, form?: string) {
  const locale = selectLocale(ctx.oidc.params?.ui_locales || ctx.cookies.get(uiLocaleCookie, { signed: false }));
  ctx.cookies.set(uiLocaleCookie, locale.bcp47, { signed: false, secure: true, httpOnly: true, sameSite: "lax" });
  const context = pageContext(locale);
  const url = new URL(ctx.href);
  const localeLinks = Object.fromEntries(context.locales.map(option => {
    url.searchParams.set("ui_locales", option.bcp47);
    return [option.bcp47, url.pathname + url.search];
  }));
  ctx.body = templates.render("provider-logout.njk", { ...context, title: context.messages.logout, form, localeLinks,
    providerAction: ctx.oidc.urlFor("end_session_confirm"), xsrf: ctx.oidc.session?.state?.secret });
}

interface Registration {
  id: string;
  secret: string;
  site: string;
  name?: string;
  homeUrl?: string;
  redirectUri: string;
  postLogoutUri: string;
  backchannelLogoutUri: string;
  allowRenewal?: boolean;
  allowPartnerLookup?: boolean;
  receiveClaims?: boolean;
}

export type LauncherApp = { name: string; homeUrl: string; site: string };

interface IssuerFile {
  jwks: { keys: JWK[] };
  cookieKeys: string[];
  clients: Registration[];
}

function readIssuerFile(path: string, origin: string): IssuerFile {
  const file = readPrivateJson(path) as IssuerFile;
  if (!file.jwks?.keys?.length || !file.jwks.keys.every(key => key.kty === "RSA" && key.d && key.alg === "RS256")) {
    throw Error("Configure private RS256 signing keys.");
  }
  if (!Array.isArray(file.cookieKeys) || !file.cookieKeys.length ||
    !file.cookieKeys.every(key => typeof key === "string" && key.length >= 32)) throw Error("Configure issuer cookie keys.");
  const host = new URL(origin).hostname.replace(/\.$/, "");
  const staging = host === stagingHost;
  for (const client of file.clients) {
    if (client.name !== undefined && (typeof client.name !== "string" || !client.name || client.name.trim() !== client.name)) {
      throw Error("Invalid partner name.");
    }
    if (client.homeUrl !== undefined) {
      const allowed = staging ? stagingPartnerOrigin(client.site) : "https://" + client.site;
      if (typeof client.homeUrl !== "string" || !/^https:\/\/[^/]/i.test(client.homeUrl) || /[\s\\]/.test(client.homeUrl)) {
        throw Error("Invalid partner home URL.");
      }
      const home = new URL(client.homeUrl);
      if (home.origin !== allowed || home.username || home.password) throw Error("Invalid partner home URL.");
    }
    const destinations = [new URL(client.redirectUri), new URL(client.postLogoutUri)];
    if (client.allowPartnerLookup === true && host === "login.signwriting.org" &&
        destinations.some(destination => {
          const hostname = destination.hostname.replace(/\.$/, "");
          return hostname === stagingHost || stagingPartnerOrigin(hostname) || destination.origin !== "https://" + client.site;
        })) {
      throw Error("Invalid production lookup partner.");
    }
    if (staging && destinations.some(uri => uri.origin !== stagingPartnerOrigin(client.site))) throw Error("Invalid staging partner.");
    const logout = new URL(client.backchannelLogoutUri);
    if (logout.hostname !== "127.0.0.1" || !["http:", "https:"].includes(logout.protocol) ||
        logout.username || logout.password || logout.hash) throw Error("Invalid loopback logout URI.");
    client.backchannelLogoutUri = logout.href;
    if (!client.id || client.id === grantManagementClient || !isRegisteredSite(client.site) || typeof client.secret !== "string" || client.secret.length < 32 ||
      !destinations.every(uri => uri.protocol === "https:")) {
      throw Error("Invalid OIDC partner registration.");
    }
  }
  return file;
}

export function createIssuer(origin: string, file: string, pool: Pool, accounts: Accounts, profiles: Profiles) {
  try {
    return configureIssuer(origin, readIssuerFile(file, origin), pool, accounts, profiles);
  } catch {
    // Provider validation errors can include the entire private JWK as their cause.
    throw Error("Could not configure OIDC. Check LOGIN_OIDC_FILE permissions, keys and client registrations.");
  }
}

function configureIssuer(origin: string, { jwks, cookieKeys, clients }: IssuerFile,
  pool: Pool, accounts: Accounts, profiles: Profiles) {
  const [receiver, extra] = clients.filter(client => client.receiveClaims === true);
  if (extra) throw Error("Only one SignPuddle claim receiver is allowed.");
  const policy = interactionPolicy.base();
  for (const prompt of policy) {
    const details = prompt.details;
    prompt.details = async ctx => {
      const original = await details(ctx);
      if (!ctx.oidc.client?.site) return original;
      const token = browserToken(ctx.req, sessionCookie);
      const account = token && await accounts.session(token, "background");
      return { ...original, loginBinding: loginBinding(ctx.req), loginAccount: account, site: ctx.oidc.client.site };
    };
  }
  policy.get("login")!.checks.add(new interactionPolicy.Check("account_session", "Sign in again", "login_required", async ctx => {
    if (!ctx.oidc.session?.accountId) return false; // The native no_session check handles this case.
    const token = browserToken(ctx.req, sessionCookie);
    const activity = ctx.oidc.prompts.has("none") ? "background" : "user";
    if (!token || await accounts.session(token, activity) !== ctx.oidc.session.accountId) return true;
    // The same-origin, response_type=none client needs only openid to complete native max_age.
    if (ctx.oidc.client?.clientId === grantManagementClient) ctx.oidc.grant?.addOIDCScope("openid");
    if (ctx.oidc.result?.login) {
      return !await accounts.bindIssuerSession(ctx.oidc.session.uid, token, ctx.oidc.session.accountId);
    }
    return false;
  }));
  const consent = policy.get("consent")!;
  consent.checks.add(new interactionPolicy.Check(
    "remember_session", "Choose whether to remember this application session", "consent_required",
    ctx => ctx.oidc.requestParamOIDCScopes.has(rememberScope) && !ctx.oidc.result?.consent,
  ));
  // The same-origin authentication request issues no token and creates no partner consent.
  for (const check of consent.checks) {
    const requiresConsent = check.check;
    check.check = ctx => ctx.oidc.client?.clientId !== grantManagementClient && requiresConsent(ctx);
  }
  const deliveries = new LogoutDeliveries(pool, new Map(clients.map(c => [c.id, c.backchannelLogoutUri])));
  const provider = new Provider(origin, {
    fetch: deliveries.fetch,
    clockTolerance: 0,
    jwks, adapter: name => postgresAdapter(pool, name),
    clients: [...clients.map(client => ({
      client_id: client.id, client_name: client.name, client_secret: client.secret, require_auth_time: true, site: client.site,
      allowPartnerLookup: client.allowPartnerLookup === true,
      grant_types: client.allowRenewal === true ? ["authorization_code", "refresh_token"] : ["authorization_code"],
      backchannel_logout_uri: client.backchannelLogoutUri, backchannel_logout_session_required: true,
      redirect_uris: [client.redirectUri], post_logout_redirect_uris: [client.postLogoutUri],
    })), {
      client_id: grantManagementClient,
      client_secret: randomBytes(32).toString("base64url"),
      response_types: ["none"], grant_types: [],
      scope: "openid", default_max_age: recentAuthenticationAge,
      redirect_uris: adminRedirectUris(origin),
    }],
    extraClientMetadata: { properties: ["site", "allowPartnerLookup"] },
    cookies: { keys: cookieKeys, long: { secure: true, signed: true }, short: { secure: true, signed: true } },
    clientAuthMethods: ["client_secret_basic"],
    responseTypes: ["code", "none"],
    async expiresWithSession(ctx, source) {
      if (!source.scopes.has("offline_access")) return true;
      // Native reuse revokes the entire grant. Give each renewable sign-in its own
      // grant while leaving the session's shared consent grant and other sign-ins intact.
      const grant = new ctx.oidc.provider.Grant({ accountId: source.accountId, clientId: source.clientId });
      grant.addOIDCScope(ctx.oidc.grant!.getOIDCScopeFiltered(source.scopes));
      source.grantId = await grant.save();
      return false;
    },
    async rotateRefreshToken(ctx) {
      const token = ctx.oidc.entities.RefreshToken!;
      const db = tokenDatabase(pool);
      const { rows: [grant] } = await db.query("SELECT last_activity FROM oidc_objects WHERE model = 'Grant' AND id = $1", [token.grantId]);
      const now = Math.floor(Date.now() / 1000);
      const session = { signedInAt: token.authTime!, remembered: token.scopes.has(rememberScope),
        lastActivity: Number(grant.last_activity ?? token.iiat) };
      // The authenticated partner reports activity since the preceding exchange.
      // It can bridge an idle deadline only with activity inside the live interval.
      for (const reported of [ctx.oidc.body?.first_activity, ctx.oidc.body?.last_activity]) {
        if (reported === undefined) continue;
        const at = Number(reported);
        if (typeof reported !== "string" || !Number.isSafeInteger(at) || at < 0 || at > now ||
            at >= sessionDeadline(session)) throw new errors.InvalidGrant("invalid application session activity");
        session.lastActivity = Math.max(session.lastActivity, at);
      }
      if (now >= sessionDeadline(session)) throw new errors.InvalidGrant("application session expired");
      if (ctx.oidc.body?.user_active === "1") session.lastActivity = now;
      await db.query("UPDATE oidc_objects SET last_activity = $1 WHERE model = 'Grant' AND id = $2",
        [session.lastActivity, token.grantId]);
      return true;
    },
    scopes: ["openid", "profile", "offline_access", rememberScope],
    claims: { openid: ["sub", "site_grants"], profile: ["locale"] },
    async findAccount(ctx, sub) {
      const profile = await profiles.get(sub, tokenDatabase(pool));
      if (!profile) return undefined;
      return { accountId: sub, async claims(use) {
        const claims = { sub, locale: profile.preferred_locale || locales.defaultLocale };
        if (use !== "userinfo") return claims;
        // The provider loads this registered client from the validated access token.
        const site = ctx.oidc.client!.site;
        return { ...claims, site_grants: await grantsForSite(pool, sub, site as string) };
      } };
    },
    interactions: { policy, async url(ctx, interaction) {
      const pushed = ctx.oidc.entities.PushedAuthorizationRequest;
      if (interaction.params.signpuddle && pushed) {
        // Consume once when the browser receives the interaction, including if it later cancels.
        // The interaction now holds the validated parameters. Retire the short-lived reference
        // so the provider's final response does not try to consume it a second time.
        await pushed.consume();
        await pushed.destroy();
      }
      const locale = selectLocale(ctx.cookies.get(uiLocaleCookie, { signed: false }) || interaction.params.ui_locales);
      return `/${locale.bcp47}/partner/${interaction.uid}`;
    } },
    pkce: { required: () => true },
    extraParams: {
      signpuddle(ctx, value, client) {
        if (value === undefined) return;
        const { params, entities, route } = ctx.oidc;
        const pushed = route === "pushed_authorization_request" || entities.PushedAuthorizationRequest;
        if (!pushed || !entryContext(client.site, value) || params?.response_type !== "code"
          || !params.state || !params.nonce || !ctx.oidc.requestParamOIDCScopes.has("openid")) {
          throw new errors.InvalidRequest("Invalid SignPuddle request");
        }
      },
    },
    features: {
      backchannelLogout: { enabled: true },
      rpInitiatedLogout: {
        enabled: true,
        logoutSource,
        postLogoutSuccessSource(ctx) {
          const locale = selectLocale(ctx.cookies.get(uiLocaleCookie, { signed: false }));
          ctx.redirect("/" + locale.bcp47 + "/signed-out");
        },
      },
      devInteractions: { enabled: false },
      revocation: { enabled: true, allowedPolicy: (_ctx, client, token) => token.clientId === client.clientId },
      pushedAuthorizationRequests: { enabled: true }, resourceIndicators: { enabled: false }, dPoP: { enabled: false },
    },
    ttl: { AuthorizationCode: 60, Interaction: 600, AccessToken: 600, IdToken: 600, Grant: (_ctx, grant) =>
        grant.getOIDCScope().split(" ").includes(rememberScope) ? rememberedLimits.absolute : defaultLimits.absolute,
      RefreshToken: (_ctx, token) => Math.max(1, token.authTime! +
        (token.scopes.has(rememberScope) ? rememberedLimits : defaultLimits).absolute - Math.floor(Date.now() / 1000)),
      Session: (_ctx, session) => session.loginTs === undefined ? defaultLimits.absolute
        : Math.max(1, session.loginTs + defaultLimits.absolute - Math.floor(Date.now() / 1000)) },
  });
  // startLogin binds exclusively to the trusted IPv4 loopback proxy.
  provider.proxy = true;
  // At end-session, native transport success means the local outbox write succeeded.
  // Surface an enqueue failure so the issuer transaction can roll back and be retried.
  provider.on("backchannel.error", () => { throw Error("Could not queue partner logout"); });
  installTokenTransactions(provider, pool);
  provider.use(async (ctx, next) => {
    await next();
    // Without an issuer session the provider auto-submits its validated form.
    // A direct Login or remembered partner session can still be active.
    if (ctx.oidc?.route === "end_session" && ctx.status === 200 && !ctx.oidc.session.accountId) {
      logoutSource(ctx as KoaContextWithOIDC);
    }
    if (ctx.oidc?.route === "end_session_confirm" && ctx.status === 303 && ctx.oidc.params.logout) {
      const token = browserToken(ctx.req, sessionCookie);
      if (token) await accounts.signOut(token, true);
      ctx.cookies.set(sessionCookie, null, { secure: true, signed: false, path: "/" });
    }
  });
  return {
    provider,
    launcherApps: clients.flatMap(({ name, homeUrl, site }) => homeUrl ? [{ name: name || site, homeUrl, site }] : []),
    deliver: () => deliveries.deliver(provider),
    deliverClaim: receiver && claimDelivery(pool, origin, jwks.keys[0], receiver),
    publishRegisteredSites: () => pool.query(`INSERT INTO oidc_registered_sites (singleton, sites, claim_issuer) VALUES (true, $1, $2)
      ON CONFLICT (singleton) DO UPDATE SET sites = EXCLUDED.sites, claim_issuer = EXCLUDED.claim_issuer`, [[...new Set([new URL(origin).hostname, ...clients.map(client => client.site)])], receiver ? origin : null]),
  };
}
