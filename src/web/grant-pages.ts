import type { Request, Response } from "express";
import { openReview, sealReview } from "./grant-review.js";
import { type LocalGrant, canDelegate, canInspectGrants, coversSite } from "../delegated-grants.js";
import type { AdminPageContext } from "./admin-destinations.js";
import { isSiteGrant, roles, type SiteGrant } from "../site-grants.js";
import { adminPage, type AdminServices } from "./admin-page.js";
import { uuid } from "./form-protection.js";

function proposedGrant(body: Record<string, unknown>): LocalGrant | undefined {
  const { country, region, role, site } = body;
  const grant = region === "" || region === undefined ? { scope: "country" as const, country, role, site }
    : { scope: "region" as const, country, region, role, site };
  return isSiteGrant(grant) ? grant : undefined;
}

export function grantPages(context: AdminPageContext, services: AdminServices) {
  const { pagePath } = context.destination;
  const { placeOptions, grants } = services;
  const { messages } = context;
  const { link, router, render, path, authorize, reauthenticate, failure } = adminPage(context, services,
    "grants.njk", messages.manageGrants, canInspectGrants, undefined, async (request, session) => {
      const body = request.body;
      if (body?.action === "confirm") {
        const draft = await openReview(session, body.review, false);
        if (draft) return sealReview(session, { target: draft.target, proposed: draft.proposed });
      }
      const target = uuid(body?.target);
      const proposed = body?.action === "create" && body.scope === undefined && proposedGrant(body);
      if (target && proposed) return sealReview(session, { target, proposed });
    });

  function denied(request: Request, response: Response, target: string | undefined, result: string) {
    const [status, problem] = result === "forbidden" ? [403, messages.grantForbidden]
      : result === "self" ? [403, messages.grantSelf]
      : result === "duplicate" ? [409, messages.grantDuplicate]
      : result === "stale" ? [409, messages.grantStale] : [422, messages.grantInvalid];
    render(request, response, status, { target, problem });
  }

  async function preview(request: Request, response: Response, target: string, proposed: LocalGrant) {
    const { session } = response.locals.admin;
    const result = await grants.previewAddition(session, target, proposed);
    if (result === "reauthenticate") return reauthenticate(request, response, session);
    if (typeof result === "string") return denied(request, response, target, result);
    const [review] = result;
    const token = await sealReview(session, { target, proposed, version: review.version });
    render(request, response, 200, { ...review, target, proposed, review: token });
  }

  router.get(pagePath, async (request, response) => {
    const { session } = response.locals.admin;
    if (request.query.state !== undefined) {
      const draft = await openReview(session, request.query.state, true);
      if (!draft) return denied(request, response, undefined, "forbidden");
      return preview(request, response, draft.target, draft.proposed);
    }
    const { target: requested, search: query } = request.query;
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
    if (result === "forbidden") return render(request, response, 403, { problem: messages.grantForbidden });
    if (result === "reauthenticate") return render(request, response, 200, { authorize });
    const [{ matches, admins, sites: registered, assignments }] = result;
    if (!target || matches.length !== 1 || matches[0].account_id !== target) {
      return render(request, response, 200, { matches, search: search || target });
    }
    const person = matches[0];
    if (target === session.accountId) {
      return render(request, response, 200, { person, target, assignments, self: true });
    }
    const grantId = uuid(request.query.grant);
    const selected = assignments.find(grant => grant.grant_id === grantId);
    if (request.query.grant !== undefined && !selected) {
      return render(request, response, 403, { target, problem: messages.grantForbidden });
    }
    const adding = !selected && (request.query.add === "1" || request.query.site !== undefined || request.query.country !== undefined);
    if (!selected && !adding) {
      return render(request, response, 200, { person, target, assignments,
        notice: request.query.saved === "1" ? messages.grantSaved : undefined });
    }
    const country = request.query.country ?? selected?.country;
    const region = selected?.scope === "region" && country === selected.country ? selected.region : undefined;
    const options = await placeOptions(country, region);
    const includesCountry = (admin: SiteGrant, code: string) => admin.scope === "global" || admin.country === code;
    const chosen = request.query.site;
    const destinations = ["*", ...registered.sort()].filter(site =>
      admins.some(admin => coversSite(admin, site) && (adding || !country || includesCountry(admin, String(country)))));
    if (chosen !== undefined && (typeof chosen !== "string" || !destinations.includes(chosen))) {
      return denied(request, response, target, "forbidden");
    }
    const countries = options.countries.filter(({ code }) => admins.some(admin =>
      (!adding || !chosen || coversSite(admin, chosen)) && includesCountry(admin, code)));
    const selectedCountry = countries.find(option => option.code === options.selectedCountry?.code);
    if (country !== undefined && !selectedCountry) {
      return render(request, response, 422, { person, target, problem: messages.invalidCountry, assignments, countries, selected, adding, site: chosen, siteChoices: destinations });
    }
    const chooseSite = adding || (selectedCountry && destinations.length > 1 && admins.some(admin => admin.site !== "*"));
    const site = chosen ?? (chooseSite && selected && destinations.includes(selected.site) ? selected.site : undefined);
    const sites = site !== undefined || chooseSite ? destinations.filter(value => value === site) : destinations;
    const wholeCountry = selectedCountry && sites.some(site =>
      canDelegate(admins, { scope: "country", country: selectedCountry.code, role: "admin", site }));
    const subdivisions = options.subdivisions.filter(({ code }) => selectedCountry && sites.some(site =>
      canDelegate(admins, { scope: "region", country: selectedCountry.code, region: code, role: "admin", site })));
    const choosingRole = adding && request.query.region !== undefined;
    const place = choosingRole ? request.query.region : region;
    if (choosingRole && (!site || !selectedCountry || !(place === "" ? wholeCountry : subdivisions.some(o => o.code === place)))) {
      return denied(request, response, target, "invalid");
    }
    render(request, response, 200, {
      adding, site, choosingRole, person, target, assignments, selected, countries, selectedCountry, subdivisions, sites, roles, wholeCountry, region: place,
      siteChoices: chooseSite ? destinations : undefined,
    });
  });

  router.post(pagePath, async (request, response) => {
    const { session } = response.locals.admin;
    const { action, scope, review } = request.body;
    if (scope === "global") return denied(request, response, undefined, "forbidden");
    if (scope !== undefined) return denied(request, response, undefined, "invalid");
    const confirmed = action === "confirm" ? await openReview(session, review, false) : undefined;
    const target = confirmed?.target ?? uuid(request.body.target);
    if (!target) return denied(request, response, undefined, "invalid");
    const grantId = uuid(request.body.grant);
    const proposed = proposedGrant(request.body);
    if (action === "create" && proposed) return preview(request, response, target, proposed);
    const mutation = action === "remove" && grantId ? { action: "remove", grantId } as const
      : action === "update" && grantId && proposed ? { action: "update", grantId, proposed } as const
      : confirmed?.version && Object.keys(request.body).every(key => ["csrf", "action", "review"].includes(key))
        ? { action: "create", proposed: confirmed.proposed, version: confirmed.version } as const : undefined;
    if (!mutation) return denied(request, response, target, "invalid");
    const result = await grants.mutate(session, target, mutation);
    if (result === "saved") return response.redirect(303, path + "?target=" + target + "&saved=1");
    if (result === "reauthenticate") return reauthenticate(request, response, session);
    denied(request, response, target, result);
  });

  router.use(failure);
  return { router, link };
}
