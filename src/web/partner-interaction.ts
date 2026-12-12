import { Router, type Request, type Response } from "express";
import Provider, { errors } from "oidc-provider";
import type { Accounts } from "../accounts/accounts.js";
import { formToken, hasValidFormToken, parseForm } from "./form-protection.js";
import type english from "./messages/en.json";

export function partnerInteraction(provider: Provider, accounts: Accounts,
  signIn: (req: Request, res: Response) => Promise<string | undefined>,
  messages: typeof english, render: (fields: Record<string, unknown>) => string) {
  const router = Router({ mergeParams: true });
  router.all<{ uid: string }>("/", async (req, res, next) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    try {
      const interaction = await provider.interactionDetails(req, res);
      if (interaction.uid !== req.params.uid) return res.sendStatus(400);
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
    const title = consent ? messages.partnerContinue.replace("{site}", String(client.site)) : messages.login;
    function page(status = 200, error?: string) {
      res.status(status).send(render({ title, consent, partner: client!.site, formAction: req.baseUrl,
        sharesLocale: String(params.scope).split(" ").includes("profile"), pagePath: "/login",
        csrf: formToken(req, res), error }));
    }
    if (req.method === "GET") return page();
    if (req.method !== "POST") return res.sendStatus(405);
    if (!hasValidFormToken(req)) return page(403, messages.invalidRequest);
    if (consent) {
      if (!session || req.body.approve !== "yes") return res.sendStatus(400);
      const grant = grantId ? await provider.Grant.find(grantId) :
        new provider.Grant({ accountId: session.accountId, clientId });
      if (!grant) return res.sendStatus(400);
      const missing = prompt.details.missingOIDCScope;
      if (Array.isArray(missing)) grant.addOIDCScope(missing.join(" "));
      return provider.interactionFinished(req, res, { consent: { grantId: await grant.save() } });
    }
    if (!await accounts.allowAttempt("login", req.ip ?? "", req.body.email, undefined)) return page(429, messages.tooManyAttempts);
    const token = await signIn(req, res);
    const accountId = token && await accounts.session(token);
    if (!accountId) return page(401, messages.signInFailed);
    await provider.interactionFinished(req, res, { login: { accountId } }, { mergeWithLastSubmission: false });
  });
  return router;
}
