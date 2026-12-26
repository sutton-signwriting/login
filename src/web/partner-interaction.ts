import { Router, type ErrorRequestHandler, type Request, type Response } from "express";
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
import { browserToken, loginBinding, sessionBinding, sessionCookie, tokenPattern, formToken, hasValidFormToken, parseForm, submittedEmail } from "./form-protection.js";
import type english from "./messages/en.json";

interface LoginForms {
  reject(res: Response, status: number): void;
  validOrigin(req: Request): boolean;
  signIn(req: Request, requiredAccount?: string): Promise<string | undefined>;
  setSession(res: Response, token: string): void;
}

type Interaction = Awaited<ReturnType<Provider["interactionDetails"]>>;
type Partner = { issuer: Provider; pool: Pool };

// Re-read after the interaction lock. Verification in another tab may have
// bound this prompt to the newly created session while the request waited.
export async function boundInteraction(provider: Provider, req: Request, res: Response) {
  const interaction = await provider.interactionDetails(req, res);
  if (interaction.result || interaction.prompt.details.loginBinding !== loginBinding(req)) {
    throw new errors.SessionNotFound("Session changed");
  }
  return interaction;
}

function ordinarySignIn({ prompt }: Interaction) {
  return prompt.reasons.length === 1 && prompt.reasons[0] === "no_session";
}

function requiredAccount(interaction: Interaction) {
  const details = interaction.prompt.details;
  if (typeof details.recoveredAccount === "string") return details.recoveredAccount;
  // An ordinary partner prompt can choose a different account from a direct Login session.
  if (!interaction.params.signpuddle && !details.registered && ordinarySignIn(interaction)) return;
  return typeof details.loginAccount === "string" ? details.loginAccount : undefined;
}

export function resetPartnerPassword({ issuer, pool }: Partner, accounts: Accounts,
  req: Request, res: Response, proof: string, password: string) {
  return submitInteraction(pool, res.locals.partnerFlow.uid, async () => {
    const interaction = await boundInteraction(issuer, req, res);
    const id = await accounts.resetPassword(proof, password, { uid: interaction.uid, requiredAccount: requiredAccount(interaction) });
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
    if (requiredAccount(initial)) {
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
  accounts: Accounts, profiles: Profiles, locale: string, forms: LoginForms,
  messages: typeof english, render: (fields: Record<string, unknown>) => string) {
  const router = Router({ mergeParams: true });
  const paths = ["/", "/forgot-password", "/reset-password", "/signup", "/verify", "/connect-signpuddle"];
  const { reject } = forms;
  router.all<{ uid: string }>(paths, async (req, res, next) => {
    res.set({
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      "Cross-Origin-Opener-Policy": "same-origin",
    });
    if (req.method === "POST" && !forms.validOrigin(req)) return reject(res, 403);
    const reset = req.path === "/reset-password";
    function missingInteraction() {
      if (!reset) return reject(res, 400);
      // The email proof can outlive authorization. Never replay a partner
      // submission as a standalone password change.
      res.locals.standaloneReset = true;
      return next("router");
    }
    try {
      const interaction = await provider.interactionDetails(req, res);
      if (interaction.result) return missingInteraction();
      if (interaction.uid !== req.params.uid) return reject(res, 400);
      if (interaction.prompt.details.site) {
        const current = await provider.Session.get(provider.createContext(req, res));
        if (interaction.prompt.details.loginBinding !== loginBinding(req)
          || current.accountId !== interaction.session?.accountId
          || (interaction.session && current.uid !== interaction.session.uid)) return reject(res, 403);
      }
      // Preserve the linking selection or retry email by POST. The destination
      // revalidates the signed interaction, holder and form token.
      const translate = req.method === "POST" && (["/", "/signup", "/forgot-password"].includes(req.path)
        || (req.path === "/connect-signpuddle" && req.query.signup === "link"));
      if ((req.method === "GET" || translate) && req.query.language) {
        const selected = metadata.locales.find(entry => entry.bcp47 === req.query.language);
        if (!selected) return reject(res, 400);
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
    const interaction: Interaction = res.locals.interaction;
    const { params, prompt, session, grantId } = interaction;
    const clientId = String(params.client_id);
    const client = await provider.Client.find(clientId);
    if (!client || !["login", "consent"].includes(prompt.name)) return reject(res, 400);
    const partner = client.site;
    const entry = entryContext(partner, params.signpuddle);
    if ((params.signpuddle && !entry) || partner !== prompt.details.site
      || !client.redirectUriAllowed(String(params.redirect_uri))) return reject(res, 400);
    const summary = entry && (entry.save ? messages.partnerSave : messages.partnerRead).replace("{entry}", entry.number);
    const partnerName = client.clientName;
    const label = (message: string) => message.replace("{site}", () => partnerName || String(partner));
    const cancelLabel = label(messages.partnerCancel);
    const continuePartner = label(messages.partnerContinue);
    const consent = prompt.name === "consent";
    const existing = browserToken(req, sessionCookie);
    const authentication = partner && existing ? await accounts.sessionAuthentication(existing) : undefined;
    if (partner && (authentication?.accountId !== prompt.details.loginAccount
      || (entry && session && authentication?.accountId !== session.accountId))) return reject(res, 403);
    const registered = prompt.details.registered === true;
    const reuseEntry = entry && ordinarySignIn(interaction);
    const reuse = (registered || reuseEntry) && authentication;
    const canRegister = partner && !session && !authentication && !consent && !requiredAccount(interaction);
    const requestedScopes = new Set(String(params.scope).split(" "));
    const offerRemember = consent && requestedScopes.has(rememberScope);
    const title = consent ? continuePartner : partner ? label(messages.partnerLogin) : messages.login;
    let privateDevice = prompt.details.privateDeviceConfirmed === true;
    function page(status = 200, error?: string) {
      const email = submittedEmail(req, interaction.uid);
      res.status(status).send(render({ title, summary, reuse: !!reuse, saving: entry?.save, email,
        canRegister, consent, offerRemember, privateDevice, partner, partnerName, cancelLabel, formAction: req.baseUrl,
        renewsSession: requestedScopes.has("offline_access"), sharesLocale: requestedScopes.has("profile"), pagePath: "/login",
        csrf: formToken(req, res, interaction.uid), error }));
    }
    if (req.path !== "/") {
      const linking = req.path === "/connect-signpuddle";
      const recovering = req.path === "/forgot-password" || req.path === "/reset-password";
      const canLink = registered && reuse && (req.query.signup === "offer" || req.query.signup === "link");
      const canRecover = partner && !consent && !reuse;
      if (!(linking ? canLink : recovering ? canRecover : canRegister)) return reject(res, 403);
      res.locals.partnerFlow = { uid: interaction.uid, loginUrl: req.baseUrl, partner, partnerName, cancelLabel,
        entrySummary: summary, continuePartner };
      return next();
    }
    if (req.method === "GET") return page();
    if (req.method !== "POST") return reject(res, 405);
    if (res.locals.oversized) return page(413, messages.accountFormTooLarge);
    if (!hasValidFormToken(req, interaction.uid)) return page(403, messages.invalidRequest);
    if (req.body.action === "language") return page();
    const cancel = partner && req.body.cancel === "yes";

    // Send cookies and redirects only after the provider result and any new session commit.
    async function submit(db?: PoolClient) {
      if (db && authentication && existing && !await lockLiveSession(db, existing, authentication.accountId, () => new Date())) {
        return () => reject(res, 403);
      }
      if (cancel) {
        await boundInteraction(provider, req, res);
        const resume = await provider.interactionResult(req, res, { error: "access_denied" });
        return () => res.redirect(303, resume);
      }
      if (consent) {
        if (!session || !existing || await accounts.session(existing) !== session.accountId) return () => reject(res, 403);
        const current = await boundInteraction(provider, req, res);
        if (offerRemember && req.body.confirmDevice === "yes") {
          current.prompt.details.privateDeviceConfirmed = true;
          await current.persist();
          return () => {
            privateDevice = true;
            page();
          };
        }
        if (req.body.approve !== "yes") return () => reject(res, 400);
        const grant = grantId ? await provider.Grant.find(grantId) :
          new provider.Grant({ accountId: session.accountId, clientId });
        if (!grant) return () => reject(res, 400);
        if (offerRemember && !(current.prompt.details.privateDeviceConfirmed === true && req.body.remember === "yes")) {
          // Narrow only this authorization code. Other sessions still use the same client grant.
          requestedScopes.delete(rememberScope);
          current.params.scope = [...requestedScopes].join(" ");
          await current.persist();
        }
        const missing = prompt.details.missingOIDCScope;
        if (Array.isArray(missing)) grant.addOIDCScope(missing.filter(scope => requestedScopes.has(scope)));
        const resume = await provider.interactionResult(req, res, { consent: { grantId: await grant.save() } });
        return () => res.redirect(303, resume);
      }
      if (reuse) {
        if (req.body.useCurrent !== "yes" || !existing || await accounts.session(existing) !== reuse.accountId) {
          return () => reject(res, 403);
        }
        await boundInteraction(provider, req, res);
        const resume = await provider.interactionResult(req, res, { login: reuse }, { mergeWithLastSubmission: false });
        return () => res.redirect(303, resume);
      }
      const current = db ? await boundInteraction(provider, req, res) : interaction;
      const token = await forms.signIn(req, requiredAccount(current));
      const login = token && await accounts.sessionAuthentication(token);
      if (!token || !login) return () => page(401, messages.signInFailed);
      const resume = await provider.interactionResult(req, res, { login }, { mergeWithLastSubmission: false });
      const profile = !entry && !(await profiles.get(login.accountId, db))?.profile_completed;
      return () => {
        forms.setSession(res, token);
        res.redirect(303, profile ? `/${locale}/profile?resume=${interaction.uid}` : resume);
      };
    }
    try {
      if (!cancel && !consent && !reuse && !await accounts.allowAttempt("login", req.ip ?? "", req.body.email, undefined)) {
        return page(429, messages.tooManyAttempts);
      }
      const respond = partner ? await submitInteraction(pool, interaction.uid, submit) : await submit();
      respond();
    } catch (error) {
      if (error instanceof errors.SessionNotFound) return reject(res, 400);
      if (!res.headersSent) return page(503, messages.accountUnavailable);
      throw error;
    }
  });
  const failure: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    reject(res, error.status >= 400 && error.status < 500 ? error.status : 503);
  };
  return router.use(failure);
}
