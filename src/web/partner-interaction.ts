import { Router, type Request, type Response } from "express";
import Provider, { errors } from "oidc-provider";
import { rememberScope } from "../oidc/session-policy.js";
import { uiLocaleCookie } from "./localization.js";
import metadata from "./locales.json" with { type: "json" };
import type { Profiles } from "../accounts/profiles.js";
import type { Accounts } from "../accounts/accounts.js";
import { browserToken, sessionCookie, formToken, hasValidFormToken, parseForm } from "./form-protection.js";
import type english from "./messages/en.json";

export function partnerInteraction(provider: Provider, accounts: Accounts, profiles: Profiles, locale: string,
  signIn: (req: Request, res: Response) => Promise<string | undefined>,
  messages: typeof english, render: (fields: Record<string, unknown>) => string) {
  const router = Router({ mergeParams: true });
  router.all<{ uid: string }>("/", async (req, res, next) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    try {
      const interaction = await provider.interactionDetails(req, res);
      if (interaction.uid !== req.params.uid) return res.sendStatus(400);
      if (req.method === "GET" && req.query.language) {
        const selected = metadata.locales.find(entry => entry.bcp47 === req.query.language);
        if (!selected) return res.sendStatus(400);
        const path = "/" + selected.bcp47 + "/partner/" + interaction.uid;
        // The provider scopes the signed interaction cookie to the original localized path.
        const { cookies } = provider.createContext(req, res);
        cookies.set(provider.cookieName("interaction"), interaction.uid, { path, secure: true, httpOnly: true,
          signed: true, sameSite: "lax", maxAge: Math.max(0, interaction.exp * 1000 - Date.now()) });
        res.cookie(uiLocaleCookie, selected.bcp47, { secure: true, httpOnly: true, sameSite: "lax", path: "/" });
        return res.redirect(303, path);
      }
      res.locals.interaction = interaction;
      next();
    } catch (error) {
      if (error instanceof errors.SessionNotFound) return res.sendStatus(400);
      throw error;
    }
  });
  router.post("/", parseForm);
  router.all("/", async (req, res) => {
    const interaction: Awaited<ReturnType<Provider["interactionDetails"]>> = res.locals.interaction;
    const { params, prompt, session, grantId } = interaction;
    const clientId = String(params.client_id);
    const client = await provider.Client.find(clientId);
    if (!client || !["login", "consent"].includes(prompt.name)) return res.sendStatus(400);
    const consent = prompt.name === "consent";
    const requestedScopes = new Set(String(params.scope).split(" "));
    const offerRemember = consent && requestedScopes.has(rememberScope);
    const title = consent ? messages.partnerContinue.replace("{site}", String(client.site)) : messages.login;
    function page(status = 200, error?: string) {
      res.status(status).send(render({ title, consent, offerRemember, partner: client!.site, formAction: req.baseUrl,
        privateDevice: prompt.details.privateDeviceConfirmed === true,
        renewsSession: requestedScopes.has("offline_access"), sharesLocale: requestedScopes.has("profile"), pagePath: "/login",
        csrf: formToken(req, res), error }));
    }
    if (req.method === "GET") return page();
    if (req.method !== "POST") return res.sendStatus(405);
    if (!hasValidFormToken(req)) return page(403, messages.invalidRequest);
    if (consent) {
      const token = browserToken(req, sessionCookie);
      if (!session || !token || await accounts.session(token) !== session.accountId) return res.sendStatus(403);
      if (offerRemember && req.body.confirmDevice === "yes") {
        prompt.details.privateDeviceConfirmed = true;
        await interaction.persist();
        return page();
      }
      if (req.body.approve !== "yes") return res.sendStatus(400);
      const grant = grantId ? await provider.Grant.find(grantId) :
        new provider.Grant({ accountId: session.accountId, clientId });
      if (!grant) return res.sendStatus(400);
      if (offerRemember && !(prompt.details.privateDeviceConfirmed === true && req.body.remember === "yes")) {
        // Narrow only this authorization code. Other sessions still use the same client grant.
        requestedScopes.delete(rememberScope);
        interaction.params.scope = [...requestedScopes].join(" ");
        await interaction.persist();
      }
      const missing = prompt.details.missingOIDCScope;
      if (Array.isArray(missing)) grant.addOIDCScope(missing.filter(scope => requestedScopes.has(scope)));
      return provider.interactionFinished(req, res, { consent: { grantId: await grant.save() } });
    }
    if (!await accounts.allowAttempt("login", req.ip ?? "", req.body.email, undefined)) return page(429, messages.tooManyAttempts);
    const token = await signIn(req, res);
    const accountId = token && await accounts.session(token);
    if (!accountId) return page(401, messages.signInFailed);
    const login = { accountId, ts: Math.floor(Date.now() / 1000) };
    const resume = await provider.interactionResult(req, res, { login }, { mergeWithLastSubmission: false });
    if (!(await profiles.get(accountId))?.profile_completed) {
      return res.redirect(303, `/${locale}/profile?resume=${interaction.uid}`);
    }
    res.redirect(303, resume);
  });
  return router;
}
