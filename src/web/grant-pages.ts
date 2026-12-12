import type { LegacyReviews } from "../accounts/legacy-reviews.js";
import type Provider from "oidc-provider";
import { Router, type ErrorRequestHandler, type Request, type Response } from "express";
import type { Accounts } from "../accounts/accounts.js";
import { canDelegate, coversSite, type DelegatedGrants } from "../delegated-grants.js";
import { grantManagementAuthorization, grantManagementPath, legacyReviewPath } from "../oidc/grant-management.js";
import { isSiteGrant, roles, type SiteGrant } from "../site-grants.js";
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
  placeOptions: ReturnType<typeof localizedPlaceOptions>, issuer: Provider, reviews: LegacyReviews) {
  const router = Router();
  const { base, locale, messages } = context;
  const path = base + grantManagementPath;
  const paths = [grantManagementPath, legacyReviewPath];
  const reviewing = (request: Request) => request.path.toLowerCase().replace(/\/$/, "") === legacyReviewPath;
  const authorization = (request: Request) => grantManagementAuthorization(issuer, base, locale.bcp47,
    reviewing(request) ? legacyReviewPath : grantManagementPath);

  function render(request: Request, response: Response, status: number, fields: Record<string, unknown>) {
    const review = reviewing(request);
    response.status(status).send(templates.render(review ? "legacy-reviews.njk" : "grants.njk", {
      ...context, title: review ? messages.legacyReviews : messages.manageGrants,
      pagePath: review ? legacyReviewPath : grantManagementPath, path: review ? base + legacyReviewPath : path, roles,
      csrf: formToken(request, response), ...fields,
    }));
  }

  router.all(paths, (_request, response, next) => {
    response.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    next();
  });
  router.post(paths, parseForm, (request, response, next) => {
    if (!hasValidFormToken(request)) return render(request, response, 403, { problem: messages.invalidRequest });
    next();
  });
  router.all(paths, async (request, response, next) => {
    const token = browserToken(request, sessionCookie);
    const accountId = token && await accounts.session(token);
    if (!token || !accountId) return response.redirect(303, base + "/login");
    const admins = await grants.adminGrants(accountId);
    if (reviewing(request) ? !reviews.authorized(admins) : !admins.length) return render(request, response, 403, { problem: messages.grantForbidden });
    const issuerSession = await issuer.Session.get(issuer.createContext(request, response));
    const session = { token, accountId, uid: issuerSession.uid, authTime: issuerSession.authTime() };
    if (issuerSession.accountId !== accountId || !await grants.recent(session)) {
      return render(request, response, request.method === "GET" ? 200 : 403, { authorize: authorization(request) });
    }
    response.locals.grantManagement = { session, admins };
    next();
  });

  router.get(grantManagementPath, async (request, response) => {
    const { admins }: { admins: SiteGrant[] } = response.locals.grantManagement;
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
    const includesCountry = (admin: SiteGrant, code: string) => admin.scope === "global" || admin.country === code;
    const countries = options.countries.filter(({ code }) => admins.some(admin => includesCountry(admin, code)));
    const selectedCountry = countries.find(option => option.code === options.selectedCountry?.code);
    if (country !== undefined && !selectedCountry) {
      return render(request, response, 422, { target, problem: messages.invalidCountry, assignments, countries, selected });
    }
    const sites = ["*", ...(await grants.registeredSites()).sort()].filter(site =>
      admins.some(admin => coversSite(admin, site) && (!selectedCountry || includesCountry(admin, selectedCountry.code))));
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
    if (result === "reauthenticate") return render(request, response, 403, { authorize: authorization(request) });
    const [status, problem] = result === "forbidden" ? [403, messages.grantForbidden]
      : result === "duplicate" ? [409, messages.grantDuplicate] : [422, messages.grantInvalid];
    render(request, response, status, { target, problem });
  });

  router.get(legacyReviewPath, async (request, response) => {
    render(request, response, 200, { cases: await reviews.pending(), recorded: request.query.recorded === "1" });
  });
  router.post(legacyReviewPath, async (request, response) => {
    const { assessment, outcome } = request.body;
    const caseId = uuid(request.body.caseId);
    const revision = uuid(request.body.revision);
    if (!caseId || !revision || typeof assessment !== "string" || !assessment.trim() || assessment.includes("\0")
      || assessment.length > 1000 || !["approved", "unresolved", "denied"].includes(outcome)) {
      return render(request, response, 422, { problem: messages.legacyDecisionInvalid });
    }
    const result = await reviews.decide(response.locals.grantManagement.session,
      { caseId, revision, assessment: assessment.trim(), outcome });
    if (result === "reauthenticate") return render(request, response, 403, { authorize: authorization(request) });
    if (result === "forbidden") return render(request, response, 403, { problem: messages.grantForbidden });
    if (result === "changed") return render(request, response, 409, { problem: messages.legacyCaseChanged });
    if (result === "conflict") return render(request, response, 409, { problem: messages.legacyOwnershipConflict });
    response.redirect(303, base + legacyReviewPath + "?recorded=1");
  });

  const failure: ErrorRequestHandler = (error, request, response, next) => {
    if (!paths.includes(request.path.toLowerCase().replace(/\/$/, ""))) return next(error);
    if (error.type === "entity.too.large") return render(request, response, 413, { problem: messages.accountFormTooLarge });
    render(request, response, 503, { problem: messages.accountUnavailable });
  };
  router.use(failure);
  return router;
}
