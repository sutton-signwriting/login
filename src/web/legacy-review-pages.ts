import { urlencoded } from "express";
import { reviewOutcomes } from "../accounts/legacy-reviews.js";
import { textField } from "../form-text.js";
import type { AdminPageContext } from "./admin-destinations.js";
import { adminPage, type AdminServices } from "./admin-page.js";
import { uuid } from "./form-protection.js";

export function legacyReviewPages(context: AdminPageContext, services: AdminServices) {
  const { pagePath } = context.destination;
  const { reviews } = services;
  const { messages } = context;
  const reviewContext = { ...context, reviewOutcomes };
  const { link, router, render, reviewQueue, path, authorize, failure } = adminPage(reviewContext, services,
    "legacy-reviews.njk", messages.legacyReviews, reviews.authorized, urlencoded({ extended: false, limit: "12kb" }));

  router.get(pagePath, async (request, response, next) => {
    if (request.query.reviewed !== "1") return next();
    const history = await reviews.reviewed(response.locals.admin.session);
    if (history === "forbidden") return render(request, response, 403, { problem: messages.grantForbidden });
    if (history === "reauthenticate") return render(request, response, 200, { authorize });
    render(request, response, 200, { history, localeQuery: "?reviewed=1" });
  });
  reviewQueue("cases", session => reviews.pending(session));
  router.post(pagePath, async (request, response) => {
    const { action, outcome } = request.body;
    const { session } = response.locals.admin;
    const reference = uuid(request.body.reference);
    const caseId = uuid(request.body.caseId);
    const revision = uuid(request.body.revision);
    const assessment = textField(request.body.assessment)?.replaceAll("\r\n", "\n");
    const result = reference && (action === "confirm" || action === "cancel")
      ? await reviews.decide(session, reference, action)
      : !action && caseId && revision && assessment && assessment.length <= 1000
        && reviewOutcomes.includes(outcome)
        ? await reviews.preview(session, { caseId, revision, assessment, outcome })
        : await reviews.pending(session);
    if (result === "reauthenticate") return render(request, response, 403, { authorize });
    if (result === "forbidden") return render(request, response, 403, { problem: messages.grantForbidden });
    if (result === "canceled") return response.redirect(303, path);
    if (typeof result === "string") return render(request, response, 409, { problem: messages.legacyCaseChanged });
    const [first] = result;
    if (first && "preview" in first) return render(request, response, 200, { cases: [first.item], preview: first.preview });
    if (first && "outcome" in first) return render(request, response, 200, { receipt: first });
    render(request, response, 422, { cases: result, invalid: { caseId, assessment, outcome }, problem: messages.legacyDecisionInvalid });
  });

  router.use(failure);
  return { router, link };
}
