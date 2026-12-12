import { canDelegate, coversSite } from "../delegated-grants.js";
import { grantManagementPath } from "../oidc/grant-management.js";
import { isSiteGrant, roles, type SiteGrant } from "../site-grants.js";
import { adminPage, type AdminServices } from "./admin-page.js";
import { uuid } from "./form-protection.js";
import type { pageContext } from "./localization.js";
import type { localizedPlaceOptions } from "./place-options.js";

function proposedGrant(body: Record<string, unknown>) {
  const { country, region, role, site } = body;
  const grant = region === "" || region === undefined ? { scope: "country" as const, country, role, site }
    : { scope: "region" as const, country, region, role, site };
  return isSiteGrant(grant) ? grant : undefined;
}

export function grantPages(context: ReturnType<typeof pageContext>, services: AdminServices,
  placeOptions: ReturnType<typeof localizedPlaceOptions>) {
  const { grants } = services;
  const { messages } = context;
  const { router, render, path, authorize, failure } = adminPage(context, services, grantManagementPath,
    "grants.njk", messages.manageGrants, admins => admins.length > 0);

  router.get(grantManagementPath, async (request, response) => {
    const { admins }: { admins: SiteGrant[] } = response.locals.admin;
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
      target, assignments, selected, countries, selectedCountry, subdivisions, sites, roles, wholeCountry, region,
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
    const result = await grants.mutate(response.locals.admin.session, target, mutation);
    if (result === "saved") return response.redirect(303, path + "?target=" + target + "&saved=1");
    if (result === "reauthenticate") return render(request, response, 403, { authorize });
    const [status, problem] = result === "forbidden" ? [403, messages.grantForbidden]
      : result === "duplicate" ? [409, messages.grantDuplicate] : [422, messages.grantInvalid];
    render(request, response, status, { target, problem });
  });

  router.use(failure);
  return router;
}
