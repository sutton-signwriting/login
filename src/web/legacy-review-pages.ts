import type { AdminDestination } from "./admin-destinations.js";
import { adminPage, type AdminServices } from "./admin-page.js";
import { uuid } from "./form-protection.js";
import type { pageContext } from "./localization.js";

export function legacyReviewPages(context: ReturnType<typeof pageContext>, services: AdminServices,
  destination: AdminDestination) {
  const { pagePath } = destination;
  const { reviews } = services;
  const { messages } = context;
  const { link, router, render, reviewQueue, path, authorize, failure } = adminPage(context, services, destination,
    "legacy-reviews.njk", messages.legacyReviews, reviews.authorized);

  reviewQueue("cases", session => reviews.pending(session));
  router.post(pagePath, async (request, response) => {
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
  return { router, link };
}
