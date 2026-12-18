import type { AdminPageContext } from "./admin-destinations.js";
import type { LegacyReviews } from "../accounts/legacy-reviews.js";
import type { Directory } from "../directory.js";
import type { localizedPlaceOptions } from "./place-options.js";
import type Provider from "oidc-provider";
import { Router, type ErrorRequestHandler, type Request, type Response } from "express";
import type { Accounts } from "../accounts/accounts.js";
import type { ActingSession, DelegatedGrants } from "../delegated-grants.js";
import { grantManagementAuthorization } from "../oidc/grant-management.js";
import type { SiteGrant } from "../site-grants.js";
import { browserToken, formToken, hasValidFormToken, parseForm, sessionCookie } from "./form-protection.js";
import { templates } from "./localization.js";

export interface AdminServices {
  accounts: Accounts;
  issuer: Provider;
  grants: DelegatedGrants;
  reviews: LegacyReviews;
  directory: Directory;
  placeOptions: ReturnType<typeof localizedPlaceOptions>;
}

export function adminPage(context: AdminPageContext, { accounts, issuer, grants }: AdminServices,
  template: string, title: string, allowed: (admins: SiteGrant[]) => boolean, parse = parseForm,
  resume?: (request: Request, session: ActingSession) => Promise<string | undefined>) {
  const router = Router();
  const { base, messages } = context;
  const { pagePath, path } = context.destination;
  const authorize = grantManagementAuthorization(issuer, context.destination);

  function render(request: Request, response: Response, status: number, fields: Record<string, unknown>) {
    response.status(status).send(templates.render(template, {
      ...context, title, pagePath, path, csrf: formToken(request, response), ...fields,
    }));
  }

  async function reauthenticate(request: Request, response: Response, session: ActingSession) {
    const state = await resume?.(request, session);
    const url = state ? authorize + "&state=" + encodeURIComponent(state) : authorize;
    render(request, response, request.method === "GET" ? 200 : 403, { authorize: url });
  }

  router.all(pagePath, (_request, response, next) => {
    response.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    next();
  });
  router.post(pagePath, parse, (request, response, next) => {
    if (!hasValidFormToken(request)) return render(request, response, 403, { problem: messages.invalidRequest });
    next();
  });
  router.all(pagePath, async (request, response, next) => {
    const token = browserToken(request, sessionCookie);
    const accountId = token && await accounts.session(token);
    if (!token || !accountId) return response.redirect(303, base + "/login?task=" + pagePath.slice(1));
    const admins = await grants.adminGrants(accountId);
    if (!allowed(admins)) return render(request, response, 403, { problem: messages.grantForbidden });
    const issuerSession = await issuer.Session.get(issuer.createContext(request, response));
    const session = { token, accountId, uid: issuerSession.uid, authTime: issuerSession.authTime() };
    if (issuerSession.accountId !== accountId || !await grants.recent(session)) {
      return reauthenticate(request, response, session);
    }
    response.locals.admin = { session, admins };
    next();
  });

  function reviewQueue(field: string, pending: (session: ActingSession) => Promise<unknown[] | "forbidden" | "reauthenticate">) {
    router.get(pagePath, async (request, response) => {
      const rows = await pending(response.locals.admin.session);
      if (rows === "forbidden") return render(request, response, 403, { problem: messages.grantForbidden });
      if (rows === "reauthenticate") return render(request, response, 200, { authorize });
      render(request, response, 200, { [field]: rows, recorded: request.query.recorded === "1" });
    });
  }

  const failure: ErrorRequestHandler = (error, request, response, next) => {
    if (request.path.toLowerCase().replace(/\/$/, "") !== pagePath) return next(error);
    if (error.type === "entity.too.large") return render(request, response, 413, { problem: messages.accountFormTooLarge });
    render(request, response, 503, { problem: messages.accountUnavailable });
  };
  return { link: { path, title, allowed }, router, render, reviewQueue, path, authorize, reauthenticate, failure };
}
