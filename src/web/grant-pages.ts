import { canDelegate, canInspectGrants, coversSite } from "../delegated-grants.js";
import type { AdminPageContext } from "./admin-destinations.js";
import { isSiteGrant, roles, type SiteGrant } from "../site-grants.js";
import { adminPage, type AdminServices } from "./admin-page.js";
import { uuid } from "./form-protection.js";

function proposedGrant(body: Record<string, unknown>) {
  const { country, region, role, site } = body;
  const grant = region === "" || region === undefined ? { scope: "country" as const, country, role, site }
    : { scope: "region" as const, country, region, role, site };
  return isSiteGrant(grant) ? grant : undefined;
}

export function grantPages(context: AdminPageContext, services: AdminServices) {
  const { pagePath } = context.destination;
  const { placeOptions, grants } = services;
  const { messages } = context;
  const { link, router, render, path, authorize, failure } = adminPage(context, services,
    "grants.njk", messages.manageGrants, canInspectGrants);

  router.get(pagePath, async (request, response) => {
    const { session } = response.locals.admin;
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
    const country = request.query.country ?? selected?.country;
    const region = selected?.scope === "region" && country === selected.country ? selected.region : undefined;
    const options = await placeOptions(country, region);
    const includesCountry = (admin: SiteGrant, code: string) => admin.scope === "global" || admin.country === code;
    const countries = options.countries.filter(({ code }) => admins.some(admin => includesCountry(admin, code)));
    const selectedCountry = countries.find(option => option.code === options.selectedCountry?.code);
    if (country !== undefined && !selectedCountry) {
      return render(request, response, 422, { person, target, problem: messages.invalidCountry, assignments, countries, selected });
    }
    const destinations = ["*", ...registered.sort()].filter(site =>
      admins.some(admin => coversSite(admin, site) && (!selectedCountry || includesCountry(admin, selectedCountry.code))));
    // Different sites can cover different regions of the same country.
    const chooseSite = selectedCountry && destinations.length > 1 && admins.some(admin => admin.site !== "*");
    const site = request.query.site ?? (chooseSite && selected && destinations.includes(selected.site) ? selected.site : undefined);
    if (site !== undefined && (typeof site !== "string" || !destinations.includes(site))) {
      return render(request, response, 403, { target, problem: messages.grantForbidden });
    }
    const sites = site !== undefined || chooseSite ? destinations.filter(value => value === site) : destinations;
    const wholeCountry = selectedCountry && sites.some(site =>
      canDelegate(admins, { scope: "country", country: selectedCountry.code, role: "admin", site }));
    const subdivisions = options.subdivisions.filter(({ code }) => selectedCountry && sites.some(site =>
      canDelegate(admins, { scope: "region", country: selectedCountry.code, region: code, role: "admin", site })));
    render(request, response, 200, {
      person, target, assignments, selected, countries, selectedCountry, subdivisions, sites, roles, wholeCountry, region,
      siteChoices: chooseSite ? destinations : undefined,
      notice: request.query.saved === "1" ? messages.grantSaved : undefined,
    });
  });

  router.post(pagePath, async (request, response) => {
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
    const result = await grants.mutate(response.locals.admin.session, target, mutation);
    if (result === "self") return render(request, response, 403, { target, problem: messages.grantSelf });
    if (result === "saved") return response.redirect(303, path + "?target=" + target + "&saved=1");
    if (result === "reauthenticate") return render(request, response, 403, { authorize });
    const [status, problem] = result === "forbidden" ? [403, messages.grantForbidden]
      : result === "duplicate" ? [409, messages.grantDuplicate] : [422, messages.grantInvalid];
    render(request, response, status, { target, problem });
  });

  router.use(failure);
  return { router, link };
}
