import type { LegacyReviews } from "../accounts/legacy-reviews.js";
import { legacyReviewPath } from "../oidc/grant-management.js";
import { adminPage, type AdminServices } from "./admin-page.js";
import { uuid } from "./form-protection.js";
import type { pageContext } from "./localization.js";

export function legacyReviewPages(context: ReturnType<typeof pageContext>, services: AdminServices, reviews: LegacyReviews) {
  const { messages } = context;
  const { router, render, path, authorize, failure } = adminPage(context, services, legacyReviewPath,
    "legacy-reviews.njk", messages.legacyReviews, admins => reviews.authorized(admins));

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
    const result = await reviews.decide(response.locals.admin.session,
      { caseId, revision, assessment: assessment.trim(), outcome });
    if (result === "reauthenticate") return render(request, response, 403, { authorize });
    if (result === "forbidden") return render(request, response, 403, { problem: messages.grantForbidden });
    if (result === "changed") return render(request, response, 409, { problem: messages.legacyCaseChanged });
    if (result === "conflict") return render(request, response, 409, { problem: messages.legacyOwnershipConflict });
    response.redirect(303, path + "?recorded=1");
  });

  router.use(failure);
  return router;
}
