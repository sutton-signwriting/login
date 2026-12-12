import type Provider from "oidc-provider";
import { Router, type ErrorRequestHandler, type Request, type Response } from "express";
import type { Accounts } from "../accounts/accounts.js";
import type { ActingSession, DelegatedGrants } from "../delegated-grants.js";
import { grantManagementAuthorization } from "../oidc/grant-management.js";
import type { SiteGrant } from "../site-grants.js";
import { browserToken, formToken, hasValidFormToken, parseForm, sessionCookie } from "./form-protection.js";
import { templates, type pageContext } from "./localization.js";

export interface AdminServices {
  accounts: Accounts;
  issuer: Provider;
  grants: DelegatedGrants;
}

export function adminPage(context: ReturnType<typeof pageContext>, { accounts, issuer, grants }: AdminServices,
  pagePath: string, template: string, title: string, allowed: (admins: SiteGrant[]) => boolean, parse = parseForm) {
  const router = Router();
  const { base, locale, messages } = context;
  const path = base + pagePath;
  const authorize = grantManagementAuthorization(issuer, base, locale.bcp47, pagePath);

  function render(request: Request, response: Response, status: number, fields: Record<string, unknown>) {
    response.status(status).send(templates.render(template, {
      ...context, title, pagePath, path, csrf: formToken(request, response), ...fields,
    }));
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
    if (!token || !accountId) return response.redirect(303, base + "/login");
    const admins = await grants.adminGrants(accountId);
    if (!allowed(admins)) return render(request, response, 403, { problem: messages.grantForbidden });
    const issuerSession = await issuer.Session.get(issuer.createContext(request, response));
    const session = { token, accountId, uid: issuerSession.uid, authTime: issuerSession.authTime() };
    if (issuerSession.accountId !== accountId || !await grants.recent(session)) {
      return render(request, response, request.method === "GET" ? 200 : 403, { authorize });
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
  return { router, render, reviewQueue, path, authorize, failure };
}
