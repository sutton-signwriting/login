import type { Request, Response } from "express";
import { openReview, sealReview, type GrantReview } from "./grant-review.js";
import { type ActingSession, type GrantDraft, type LocalGrant, canInspectGrants, coversSite } from "../delegated-grants.js";
import type { AdminPageContext } from "./admin-destinations.js";
import { covers, isSiteGrant, roles } from "../site-grants.js";
import { adminPage, type AdminServices } from "./admin-page.js";
import { uuid } from "./form-protection.js";

function proposedGrant(body: Record<string, unknown>): LocalGrant | undefined {
  const { country, region, role, site } = body;
  const grant = region === "" || region === undefined ? { scope: "country" as const, country, role, site }
    : { scope: "region" as const, country, region, role, site };
  return isSiteGrant(grant) ? grant : undefined;
}

async function submittedReview(session: ActingSession, body: Record<string, unknown>):
  Promise<GrantReview | undefined> {
  if (!body || body.scope !== undefined) return;
  const { action } = body;
  if (action === "confirm" && Object.keys(body).every(key => ["csrf", "action", "review"].includes(key))) {
    return openReview(session, body.review, "confirm");
  }
  const target = uuid(body.target);
  if (!target) return;
  const grantId = uuid(body.grant);
  if (action === "remove" && grantId) return { target, change: { action, grantId } };
  const proposed = proposedGrant(body);
  if (!proposed) return;
  if (action === "create") return { target, change: { action, proposed } };
  if (action === "update" && grantId) return { target, change: { action, grantId, proposed } };
}

function placeFields({ target, change }: GrantDraft) {
  if (change.action === "remove") return;
  const { proposed } = change;
  return { target, ...(change.action === "update" ? { grant: change.grantId } : {}),
    site: proposed.site, country: proposed.country,
    region: proposed.scope === "region" ? proposed.region : "", role: proposed.role };
}

export function grantPages(context: AdminPageContext, services: AdminServices) {
  const { pagePath } = context.destination;
  const { placeOptions, grants } = services;
  const { messages } = context;
  const { link, router, render, path, authorize, reauthenticate, failure } = adminPage(context, services,
    "grants.njk", messages.manageGrants, canInspectGrants, undefined, async (request, session) => {
      const draft = await submittedReview(session, request.body);
      if (draft) return sealReview(session, { target: draft.target, change: draft.change });
    });

  const problems = {
    forbidden: [403, messages.grantForbidden],
    self: [403, messages.grantSelf],
    duplicate: [409, messages.grantDuplicate],
    stale: [409, messages.grantStale],
    unchanged: [422, messages.grantNoChange],
    invalid: [422, messages.grantInvalid],
  } as const;
  type Problem = keyof typeof problems;

  function denied(request: Request, response: Response, target: string | undefined, result: Problem) {
    const [status, problem] = problems[result];
    render(request, response, status, { target, problem });
  }

  async function preview(request: Request, response: Response, draft: GrantDraft) {
    const { session } = response.locals.admin;
    const result = await grants.preview(session, draft);
    if (typeof result === "string") return handleProblem(request, response, draft, result);
    const [review] = result;
    const { target, change } = draft;
    const token = await sealReview(session, { target, change, version: review.version });
    const fields = placeFields(draft);
    const back = fields && path + "?" + new URLSearchParams(fields);
    render(request, response, 200, { ...review, target, review: token, back });
  }

  function handleProblem(request: Request, response: Response, draft: GrantDraft, result: Problem | "reauthenticate") {
    if (result === "reauthenticate") return reauthenticate(request, response, response.locals.admin.session);
    const fields = placeFields(draft);
    if (fields && result !== "forbidden" && result !== "self") {
      return show(request, response, fields, result);
    }
    denied(request, response, draft.target, result);
  }

  router.get(pagePath, async (request, response) => {
    const { session } = response.locals.admin;
    if (request.query.state !== undefined) {
      const draft = await openReview(session, request.query.state, "resume");
      if (!draft) return denied(request, response, undefined, "forbidden");
      return preview(request, response, draft);
    }
    return show(request, response, request.query);
  });

  async function show(request: Request, response: Response, fields: Record<string, unknown>, error?: Problem) {
    const { session } = response.locals.admin;
    const { target: requested, search: query } = fields;
    if (requested === undefined && query === undefined) return render(request, response, 200, {});
    if (requested !== undefined && !uuid(requested)) {
      return render(request, response, 422, { problem: messages.grantAccountRequired });
    }
    const search = requested === undefined && typeof query === "string" ? query.trim() : "";
    if (requested === undefined && (!search || search.includes("\0") || Array.from(search).length > 80)) {
      return render(request, response, 422, {
        search: search.includes("\0") ? "" : search, searchError: messages.grantSearchInvalid,
      });
    }
    const target = uuid(requested ?? search);
    const result = await grants.inspect(session, search, target);
    if (result === "forbidden") return denied(request, response, undefined, result);
    if (result === "reauthenticate") return render(request, response, 200, { authorize });
    const [{ matches, admins, sites: registered, assignments }] = result;
    if (!target || matches.length !== 1 || matches[0].account_id !== target) {
      if (error) return denied(request, response, target, "invalid");
      return render(request, response, 200, { matches, search: search || target });
    }
    const person = matches[0];
    if (target === session.accountId) {
      if (error) return denied(request, response, target, "self");
      return render(request, response, 200, { person, target, assignments, self: true });
    }
    const grantId = uuid(fields.grant);
    const selected = assignments.find(grant => grant.grant_id === grantId);
    if (fields.grant !== undefined && !selected) {
      return denied(request, response, target, error === "stale" ? "stale" : "forbidden");
    }
    if (!selected && fields.add !== "1" && fields.site === undefined && fields.country === undefined) {
      return render(request, response, 200, { person, target, assignments,
        notice: fields.saved === "1" ? messages.grantSaved : undefined });
    }
    const { country } = fields;
    const siteChoices = ["*", ...registered.sort()].filter(value => admins.some(admin => coversSite(admin, value)));
    const site = siteChoices.find(choice => choice === fields.site);
    if (fields.site !== undefined && !site && error !== "invalid") {
      return denied(request, response, target, "forbidden");
    }
    const eligible = admins.filter(admin => !site || coversSite(admin, site));
    const options = await placeOptions(country, fields.region);
    const countries = options.countries.filter(({ code }) =>
      eligible.some(admin => admin.scope === "global" || admin.country === code));
    const selectedCountry = countries.find(option => option.code === options.selectedCountry?.code);
    const wholeCountry = selectedCountry && eligible.some(admin =>
      covers(admin, "admin", { scope: "country", country: selectedCountry.code }));
    const subdivisions = options.subdivisions.filter(({ code }) => selectedCountry && eligible.some(admin =>
      covers(admin, "admin", { scope: "region", country: selectedCountry.code, region: code })));
    const role = roles.find(role => role === (fields.role ?? selected?.role));
    const choosingRole = fields.region !== undefined && fields.step !== "place";
    const place = fields.region ?? (selected?.scope === "region" && country === selected.country ? selected.region : undefined);
    const validRegion = subdivisions.some(option => option.code === place);
    const validPlace = site && selectedCountry && (place === "" ? wholeCountry : validRegion);
    const [status, problem] = error ? problems[error]
      : country !== undefined && !selectedCountry ? [422, messages.invalidCountry]
      : choosingRole && !validPlace ? problems.invalid : [200, undefined];
    const back = validPlace && typeof place === "string" ? path + "?" + new URLSearchParams({
      target, ...(selected && { grant: selected.grant_id }), site, country: selectedCountry.code,
      region: place, step: "place", role: role ?? "",
    }) : undefined;
    render(request, response, status, {
      guided: true, site, siteChoices, choosingRole: choosingRole && validPlace, person, target, selected, countries,
      selectedCountry, subdivisions, roles, chosenRole: role, wholeCountry, region: validRegion ? place : "", back, problem,
    });
  }

  router.post(pagePath, async (request, response) => {
    const { session } = response.locals.admin;
    const { action, scope } = request.body;
    if (scope === "global") return denied(request, response, undefined, "forbidden");
    if (scope !== undefined) return denied(request, response, undefined, "invalid");
    const draft = await submittedReview(session, request.body);
    if (!draft) {
      const { target, grant, site, country, region, role } = request.body;
      if (uuid(target) && (action === "create" || (action === "update" && uuid(grant)))) {
        return show(request, response, { target, grant: action === "update" ? grant : undefined,
          site, country, region, role, add: "1" }, "invalid");
      }
      return denied(request, response, undefined, "invalid");
    }
    if (!draft.version) return preview(request, response, draft);
    const result = await grants.mutate(session, draft, draft.version);
    if (result === "saved") return response.redirect(303, path + "?target=" + draft.target + "&saved=1");
    return handleProblem(request, response, draft, result);
  });

  router.use(failure);
  return { router, link };
}
