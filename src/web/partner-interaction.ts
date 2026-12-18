import { Router, type Request, type Response } from "express";
import Provider, { errors } from "oidc-provider";
import type { Pool, PoolClient } from "pg";
import type { LegacyClaims } from "../accounts/legacy-claims.js";
import { entryContext } from "../oidc/signpuddle.js";
import { submitInteraction } from "../oidc/token-transaction.js";
import { rememberScope } from "../oidc/session-policy.js";
import { uiLocaleCookie } from "./localization.js";
import metadata from "./locales.json" with { type: "json" };
import type { Profiles } from "../accounts/profiles.js";
import { lockLiveSession, type Accounts } from "../accounts/accounts.js";
import { browserToken, loginBinding, sessionBinding, sessionCookie, tokenPattern, formToken, hasValidFormToken, parseForm } from "./form-protection.js";
import type english from "./messages/en.json";

interface Credentials {
  signIn(req: Request, requiredAccount?: string): Promise<string | undefined>;
  setSession(res: Response, token: string): void;
}

type Partner = { issuer: Provider; pool: Pool };

// Re-read after the interaction lock. Verification in another tab may have
// bound this prompt to the newly created session while the request waited.
async function boundInteraction(provider: Provider, req: Request, res: Response) {
  const interaction = await provider.interactionDetails(req, res);
  if (interaction.prompt.details.loginBinding !== loginBinding(req)) throw new errors.SessionNotFound("Session changed");
  return interaction;
}

function requiredAccount(details: Record<string, unknown>) {
  if (typeof details.loginAccount === "string") return details.loginAccount;
  return typeof details.recoveredAccount === "string" ? details.recoveredAccount : undefined;
}

export function resetPartnerPassword({ issuer, pool }: Partner, accounts: Accounts,
  req: Request, res: Response, proof: string, password: string) {
  return submitInteraction(pool, res.locals.partnerFlow.uid, async () => {
    const interaction = await boundInteraction(issuer, req, res);
    const details = interaction.prompt.details;
    const id = await accounts.resetPassword(proof, password, { uid: interaction.uid, requiredAccount: requiredAccount(details) });
    if (!id) return;
    // The credential write may have waited past authorization expiry.
    // Pin the next sign-in only if the interaction is still live.
    const current = await boundInteraction(issuer, req, res);
    current.prompt.details.recoveredAccount = id;
    await current.persist();
    return id;
  });
}

export function verifyPartnerRegistration({ issuer, pool }: Partner, accounts: Accounts, claims: LegacyClaims,
  req: Request, res: Response, submit: () => ReturnType<Accounts["submitRegistration"]>) {
  const uid = res.locals.partnerFlow.uid;
  return submitInteraction(pool, uid, async db => {
    const initial = await boundInteraction(issuer, req, res);
    if (requiredAccount(initial.prompt.details)) {
      throw new errors.SessionNotFound("Registration changed");
    }
    const result = await submit();
    if (result.status !== "verified") return result;
    const login = await accounts.sessionAuthentication(result.session);
    if (!login) throw new errors.SessionNotFound("Missing registration session");
    const { matches } = await claims.emailMatches({ id: result.id, token: result.session }, db);
    if (matches.length) {
      const interaction = await boundInteraction(issuer, req, res);
      const details = interaction.prompt.details;
      // Only this newly verified session may finish or cancel the pending login.
      details.loginBinding = sessionBinding(result.session);
      details.loginAccount = result.id;
      details.registered = true;
      await interaction.persist();
      return { ...result, resume: undefined };
    }
    const resume = await issuer.interactionResult(req, res, { login }, { mergeWithLastSubmission: false });
    return { ...result, resume };
  });
}

export function partnerInteraction({ issuer: provider, pool }: Partner,
  accounts: Accounts, profiles: Profiles, locale: string, credentials: Credentials,
  messages: typeof english, render: (fields: Record<string, unknown>) => string) {
  const router = Router({ mergeParams: true });
  const paths = ["/", "/forgot-password", "/reset-password", "/signup", "/verify", "/connect-signpuddle"];
  router.all<{ uid: string }>(paths, async (req, res, next) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    const reset = req.path === "/reset-password";
    function missingInteraction() {
      if (!reset) return res.sendStatus(400);
      // The email proof can outlive authorization. Never replay a partner
      // submission as a standalone password change.
      res.locals.standaloneReset = true;
      return next("router");
    }
    try {
      const interaction = await provider.interactionDetails(req, res);
      if (interaction.result) return missingInteraction();
      if (interaction.uid !== req.params.uid) return res.sendStatus(400);
      if (interaction.params.signpuddle) {
        const current = await provider.Session.get(provider.createContext(req, res));
        if (interaction.prompt.details.loginBinding !== loginBinding(req)
          || current.accountId !== interaction.session?.accountId
          || (interaction.session && current.uid !== interaction.session.uid)) return res.sendStatus(403);
      }
      // Replay only a local linking form at the chosen locale. The destination
      // revalidates the signed interaction, holder and form token.
      const translate = req.method === "POST" && req.path === "/connect-signpuddle" && req.query.signup === "link";
      if ((req.method === "GET" || translate) && req.query.language) {
        const selected = metadata.locales.find(entry => entry.bcp47 === req.query.language);
        if (!selected) return res.sendStatus(400);
        const path = "/" + selected.bcp47 + "/partner/" + interaction.uid;
        // The provider scopes the signed interaction cookie to the original localized path.
        const { cookies } = provider.createContext(req, res);
        cookies.set(provider.cookieName("interaction"), interaction.uid, { path, secure: true, httpOnly: true,
          signed: true, sameSite: "lax", maxAge: Math.max(0, interaction.exp * 1000 - Date.now()) });
        res.cookie(uiLocaleCookie, selected.bcp47, { secure: true, httpOnly: true, sameSite: "lax", path: "/" });
        const step = req.query.signup;
        const token = req.query.token;
        const query = reset && typeof token === "string" && tokenPattern.test(token) ? "?token=" + token
          : step === "link" || step === "offer" ? "?signup=" + step : "";
        return res.redirect(translate ? 307 : 303, path + (req.path === "/" ? "" : req.path) + query);
      }
      res.locals.interaction = interaction;
      next();
    } catch (error) {
      if (error instanceof errors.SessionNotFound) return missingInteraction();
      throw error;
    }
  });
  router.post("/", (req, res, next) => parseForm(req, res, error => {
    if (error?.type !== "entity.too.large" && error?.type !== "parameters.too.many") return next(error);
    res.locals.oversized = true;
    next();
  }));
  router.all(paths, async (req, res, next) => {
    const interaction: Awaited<ReturnType<Provider["interactionDetails"]>> = res.locals.interaction;
    const { params, prompt, session, grantId } = interaction;
    const clientId = String(params.client_id);
    const client = await provider.Client.find(clientId);
    if (!client || !["login", "consent"].includes(prompt.name)) return res.sendStatus(400);
    const partner = client.site;
    const entry = entryContext(partner, params.signpuddle);
    if (params.signpuddle && (!entry || partner !== prompt.details.site
      || !client.redirectUriAllowed(String(params.redirect_uri)))) return res.sendStatus(400);
    const summary = entry && (entry.save ? messages.partnerSave : messages.partnerRead).replace("{entry}", entry.number);
    const consent = prompt.name === "consent";
    const existing = browserToken(req, sessionCookie);
    const authentication = entry && existing ? await accounts.sessionAuthentication(existing) : undefined;
    if (entry && (authentication?.accountId !== prompt.details.loginAccount
      || (session && authentication?.accountId !== session.accountId))) return res.sendStatus(403);
    const registered = prompt.details.registered === true;
    const reuse = (registered || (prompt.reasons.length === 1 && prompt.reasons[0] === "no_session")) && authentication;
    const canRegister = entry && !session && !authentication && !consent && !requiredAccount(prompt.details);
    const requestedScopes = new Set(String(params.scope).split(" "));
    const offerRemember = consent && requestedScopes.has(rememberScope);
    const title = consent ? messages.partnerContinue.replace("{site}", String(partner)) : messages.login;
    function page(status = 200, error?: string) {
      const email = hasValidFormToken(req, interaction.uid) && typeof req.body?.email === "string"
        ? req.body.email.trim().slice(0, 254) : "";
      res.status(status).send(render({ title, summary, reuse: !!reuse, credentials: !!entry, saving: entry?.save, email,
        canRegister, consent, offerRemember, partner, formAction: req.baseUrl,
        privateDevice: prompt.details.privateDeviceConfirmed === true,
        renewsSession: requestedScopes.has("offline_access"), sharesLocale: requestedScopes.has("profile"), pagePath: "/login",
        csrf: formToken(req, res, interaction.uid), error }));
    }
    if (entry) res.set({
      "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      "Cross-Origin-Opener-Policy": "same-origin",
    });
    if (req.path !== "/") {
      const linking = req.path === "/connect-signpuddle";
      const recovering = req.path === "/forgot-password" || req.path === "/reset-password";
      const canLink = registered && reuse && (req.query.signup === "offer" || req.query.signup === "link");
      const canRecover = entry && !consent && !reuse;
      if (!(linking ? canLink : recovering ? canRecover : canRegister)) return res.sendStatus(403);
      res.locals.partnerFlow = { uid: interaction.uid, loginUrl: req.baseUrl, partner, entrySummary: summary,
        continuePartner: messages.partnerContinue.replace("{site}", String(partner)) };
      return next();
    }
    if (req.method === "GET") return page();
    if (req.method !== "POST") return res.sendStatus(405);
    if (res.locals.oversized) return page(413, messages.accountFormTooLarge);
    if (!hasValidFormToken(req, interaction.uid)) return page(403, messages.invalidRequest);
    const cancel = entry && req.body.cancel === "yes";

    // Send cookies and redirects only after the provider result and any new session commit.
    async function submit(db?: PoolClient) {
      const current = db ? await boundInteraction(provider, req, res) : interaction;
      if (db && authentication && existing && !await lockLiveSession(db, existing, authentication.accountId, () => new Date())) {
        return () => res.sendStatus(403);
      }
      if (cancel) {
        const resume = await provider.interactionResult(req, res, { error: "access_denied" });
        return () => res.redirect(303, resume);
      }
      if (consent) {
        const token = existing;
        if (!session || !token || await accounts.session(token) !== session.accountId) return () => res.sendStatus(403);
        if (offerRemember && req.body.confirmDevice === "yes") {
          prompt.details.privateDeviceConfirmed = true;
          await interaction.persist();
          return () => page();
        }
        if (req.body.approve !== "yes") return () => res.sendStatus(400);
        const grant = grantId ? await provider.Grant.find(grantId) :
          new provider.Grant({ accountId: session.accountId, clientId });
        if (!grant) return () => res.sendStatus(400);
        if (offerRemember && !(prompt.details.privateDeviceConfirmed === true && req.body.remember === "yes")) {
          // Narrow only this authorization code. Other sessions still use the same client grant.
          requestedScopes.delete(rememberScope);
          interaction.params.scope = [...requestedScopes].join(" ");
          await interaction.persist();
        }
        const missing = prompt.details.missingOIDCScope;
        if (Array.isArray(missing)) grant.addOIDCScope(missing.filter(scope => requestedScopes.has(scope)));
        const resume = await provider.interactionResult(req, res, { consent: { grantId: await grant.save() } });
        return () => res.redirect(303, resume);
      }
      if (reuse) {
        if (req.body.useCurrent !== "yes" || !existing || await accounts.session(existing) !== reuse.accountId) {
          return () => res.sendStatus(403);
        }
        const resume = await provider.interactionResult(req, res, { login: reuse }, { mergeWithLastSubmission: false });
        return () => res.redirect(303, resume);
      }
      const token = await credentials.signIn(req, authentication?.accountId ?? requiredAccount(current.prompt.details));
      const login = token && await accounts.sessionAuthentication(token);
      if (!token || !login) return () => page(401, messages.signInFailed);
      const resume = await provider.interactionResult(req, res, { login }, { mergeWithLastSubmission: false });
      const profile = !entry && !(await profiles.get(login.accountId))?.profile_completed;
      return () => {
        credentials.setSession(res, token);
        res.redirect(303, profile ? `/${locale}/profile?resume=${interaction.uid}` : resume);
      };
    }
    try {
      if (!cancel && !consent && !reuse && !await accounts.allowAttempt("login", req.ip ?? "", req.body.email, undefined)) {
        return page(429, messages.tooManyAttempts);
      }
      const respond = entry ? await submitInteraction(pool, interaction.uid, submit) : await submit();
      respond();
    } catch (error) {
      if (error instanceof errors.SessionNotFound) return res.sendStatus(400);
      if (entry && !res.headersSent) return page(503, messages.accountUnavailable);
      throw error;
    }
  });
  return router;
}
