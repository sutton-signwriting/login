import { urlencoded } from "express";
import { reviewOutcomes as allowedOutcomes } from "../accounts/legacy-reviews.js";
import { textField } from "../form-text.js";
import type { AdminPageContext } from "./admin-destinations.js";
import { adminPage, type AdminServices } from "./admin-page.js";
import { uuid } from "./form-protection.js";

export function legacyReviewPages(context: AdminPageContext, services: AdminServices) {
  const { pagePath } = context.destination;
  const { reviews } = services;
  const { messages } = context;
  const dispute = pagePath === "/admin/ownership-disputes";
  const reviewOutcomes = allowedOutcomes(dispute);
  const reviewContext = { ...context, reviewOutcomes, dispute };
  const { link, router, render, reviewQueue, path, authorize, failure } = adminPage(reviewContext, services,
    "legacy-reviews.njk", dispute ? messages.ownershipDisputes : messages.legacyReviews, reviews.authorized, urlencoded({ extended: false, limit: "24kb" }));

  router.get(pagePath, async (request, response, next) => {
    const waiting = request.query.waiting === "1";
    if (!waiting && request.query.reviewed !== "1") return next();
    const result = waiting ? await reviews.waiting(response.locals.admin.session, dispute) : await reviews.reviewed(response.locals.admin.session, dispute);
    if (result === "forbidden") return render(request, response, 403, { problem: messages.grantForbidden });
    if (result === "reauthenticate") return render(request, response, 200, { authorize });
    render(request, response, 200, waiting ? { waiting: result, localeQuery: "?waiting=1" } : { history: result, localeQuery: "?reviewed=1" });
  });
  reviewQueue("cases", session => reviews.pending(session, dispute));
  router.post(pagePath, async (request, response) => {
    const { action, outcome } = request.body;
    const { session } = response.locals.admin;
    const reference = uuid(request.body.reference);
    const caseId = uuid(request.body.caseId);
    const revision = uuid(request.body.revision);
    const assessment = textField(request.body.assessment)?.replaceAll("\r\n", "\n");
    const question = outcome === "waiting" ? textField(request.body.question) : undefined;
    const result = reference && (action === "confirm" || action === "cancel")
      ? await reviews.decide(session, reference, action, dispute)
      : !action && caseId && revision && assessment && assessment.length <= 1000
        && reviewOutcomes.includes(outcome) && (outcome !== "waiting" || (question && question.length <= 1000))
        ? await reviews.preview(session, { caseId, revision, assessment, outcome, question, dispute })
        : await reviews.pending(session, dispute);
    if (result === "reauthenticate") return render(request, response, 403, { authorize });
    if (result === "forbidden") return render(request, response, 403, { problem: messages.grantForbidden });
    if (result === "canceled") return response.redirect(303, path);
    if (typeof result === "string") return render(request, response, 409, { problem: messages.legacyCaseChanged });
    const [first] = result;
    if (first && "preview" in first) return render(request, response, 200, { cases: [first.item], preview: first.preview });
    if (first && "outcome" in first) return render(request, response, 200, { receipt: first });
    render(request, response, 422, { cases: result, invalid: { caseId, assessment, outcome, question: textField(request.body.question) },
      problem: outcome === "waiting" ? messages.questionInvalid : messages.legacyDecisionInvalid });
  });

  router.use(failure);
  return { router, link };
}
