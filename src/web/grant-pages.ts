import type Provider from "oidc-provider";
import { Router, type ErrorRequestHandler, type Request, type Response } from "express";
import type { Accounts } from "../accounts/accounts.js";
import { canDelegate, type DelegatedGrants } from "../delegated-grants.js";
import { grantManagementAuthorization, grantManagementPath } from "../oidc/grant-management.js";
import { isSiteGrant, roles } from "../site-grants.js";
import { browserToken, formToken, hasValidFormToken, parseForm, sessionCookie } from "./form-protection.js";
import { templates, type pageContext } from "./localization.js";
import type { localizedPlaceOptions } from "./place-options.js";

function uuid(value: unknown) {
  return typeof value === "string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
    ? value.toLowerCase() : undefined;
}

function proposedGrant(body: Record<string, unknown>) {
  const { country, region, role, site } = body;
  const grant = region === "" || region === undefined ? { scope: "country" as const, country, role, site }
    : { scope: "region" as const, country, region, role, site };
  return isSiteGrant(grant) ? grant : undefined;
}

export function grantPages(context: ReturnType<typeof pageContext>, accounts: Accounts, grants: DelegatedGrants,
  placeOptions: ReturnType<typeof localizedPlaceOptions>, issuer: Provider) {
  const router = Router();
  const { base, locale, messages } = context;
  const path = base + grantManagementPath;
  const authorize = grantManagementAuthorization(issuer, base, locale.bcp47);

  function render(request: Request, response: Response, status: number, fields: Record<string, unknown>) {
    response.status(status).send(templates.render("grants.njk", {
      ...context, title: messages.manageGrants, pagePath: grantManagementPath, path, roles,
      csrf: formToken(request, response), ...fields,
    }));
  }

  router.all(grantManagementPath, (_request, response, next) => {
    response.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    next();
  });
  router.post(grantManagementPath, parseForm, (request, response, next) => {
    if (!hasValidFormToken(request)) return render(request, response, 403, { problem: messages.invalidRequest });
    next();
  });
  router.all(grantManagementPath, async (request, response, next) => {
    const token = browserToken(request, sessionCookie);
    const accountId = token && await accounts.session(token);
    if (!token || !accountId) return response.redirect(303, base + "/login");
    const admins = await grants.administrators(accountId);
    if (!admins.length) return render(request, response, 403, { problem: messages.grantForbidden });
    const issuerSession = await issuer.Session.get(issuer.createContext(request, response));
    const session = { token, accountId, uid: issuerSession.uid, authTime: issuerSession.authTime() };
    if (issuerSession.accountId !== accountId || !await grants.recent(session)) {
      return render(request, response, request.method === "GET" ? 200 : 403, { authorize });
    }
    response.locals.grantManagement = { session, admins };
    next();
  });

  router.get(grantManagementPath, async (request, response) => {
    const { admins }: { admins: Awaited<ReturnType<DelegatedGrants["administrators"]>> } = response.locals.grantManagement;
    const target = uuid(request.query.target);
    if (!target) {
      const problem = request.query.target !== undefined ? messages.grantAccountRequired : undefined;
      return render(request, response, problem ? 422 : 200, { problem });
    }
    const assignments = await grants.assignments(target, admins);
    const grantId = uuid(request.query.grant);
    const selected = assignments.find(grant => grant.grant_id === grantId);
    if (request.query.grant !== undefined && !selected) {
      return render(request, response, 403, { target, problem: messages.grantForbidden });
    }
    const country = request.query.country ?? selected?.country;
    const region = selected?.scope === "region" && country === selected.country ? selected.region : undefined;
    const options = await placeOptions(country, region);
    const coversCountry = (code: string) => admins.some(admin => admin.scope === "global" || admin.country === code);
    const countries = options.countries.filter(option => coversCountry(option.code));
    const selectedCountry = countries.find(option => option.code === options.selectedCountry?.code);
    if (country !== undefined && !selectedCountry) {
      return render(request, response, 422, { target, problem: messages.invalidCountry, assignments, countries, selected });
    }
    const sites = ["*", ...(await grants.registeredSites()).sort()].filter(site =>
      admins.some(admin => (admin.site === "*" || admin.site === site) &&
        (!selectedCountry || admin.scope === "global" || admin.country === selectedCountry.code)));
    const wholeCountry = selectedCountry && sites.some(site =>
      canDelegate(admins, { scope: "country", country: selectedCountry.code, role: "admin", site }));
    const subdivisions = options.subdivisions.filter(({ code }) => selectedCountry && sites.some(site =>
      canDelegate(admins, { scope: "region", country: selectedCountry.code, region: code, role: "admin", site })));
    render(request, response, 200, {
      target, assignments, selected, countries, selectedCountry, subdivisions, sites, wholeCountry, region,
      notice: request.query.saved === "1" ? messages.grantSaved : undefined,
    });
  });

  router.post(grantManagementPath, async (request, response) => {
    const target = uuid(request.body.target);
    const grantId = uuid(request.body.grant);
    const { action, scope } = request.body;
    const proposed = proposedGrant(request.body);
    if (scope === "global") return render(request, response, 403, { target, problem: messages.grantForbidden });
    const mutation = action === "remove" && grantId ? { action, grantId } as const
      : action === "update" && grantId && proposed ? { action, grantId, proposed } as const
      : action === "create" && proposed ? { action, proposed } as const : undefined;
    if (scope !== undefined || !target || !mutation) {
      return render(request, response, 422, { target, problem: messages.grantInvalid });
    }
    const result = await grants.mutate(response.locals.grantManagement.session, target, mutation);
    if (result === "saved") return response.redirect(303, path + "?target=" + target + "&saved=1");
    if (result === "reauthenticate") return render(request, response, 403, { authorize });
    const [status, problem] = result === "forbidden" ? [403, messages.grantForbidden]
      : result === "duplicate" ? [409, messages.grantDuplicate] : [422, messages.grantInvalid];
    render(request, response, status, { target, problem });
  });

  const failure: ErrorRequestHandler = (error, request, response, next) => {
    if (request.path !== grantManagementPath) return next(error);
    if (error.type === "entity.too.large") return render(request, response, 413, { problem: messages.accountFormTooLarge });
    render(request, response, 503, { problem: messages.accountUnavailable });
  };
  router.use(failure);
  return router;
}
