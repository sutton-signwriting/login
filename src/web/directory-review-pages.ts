import { urlencoded } from "express";
import { directoryOutcomes, type Directory } from "../directory.js";
import { directoryReviewPath } from "../oidc/grant-management.js";
import { adminPage, type AdminServices } from "./admin-page.js";
import { uuid } from "./form-protection.js";
import type { pageContext } from "./localization.js";

const parseDecision = urlencoded({ extended: false, limit: "16kb" });

export function directoryReviewPages(context: ReturnType<typeof pageContext>, services: AdminServices, directory: Directory) {
  const { messages } = context;
  const { router, render, path, authorize, failure } = adminPage(context, services, directoryReviewPath,
    "directory-reviews.njk", messages.directoryReviews, admins => directory.authorized(admins), parseDecision);

  router.get(directoryReviewPath, async (request, response) => {
    const entries = await directory.pending(response.locals.admin.admins);
    render(request, response, 200, { entries, recorded: request.query.recorded === "1" });
  });
  router.post(directoryReviewPath, async (request, response) => {
    const id = uuid(request.body?.entryId);
    const revision = uuid(request.body?.revision);
    const outcome = directoryOutcomes.find(value => value === request.body?.outcome);
    const rawReason = request.body?.reason ?? "";
    const reason = typeof rawReason === "string" && !rawReason.includes("\0") ? rawReason.trim() : undefined;
    if (!id || !revision || !outcome || reason === undefined || Array.from(reason).length > 1000
      || (outcome === "changes-requested" && !reason)) {
      return render(request, response, 422, { problem: messages.directoryDecisionInvalid });
    }
    const result = await directory.decide(response.locals.admin.session, { id, revision, outcome, reason: reason || null });
    if (result === "reauthenticate") return render(request, response, 403, { authorize });
    if (result === "forbidden") return render(request, response, 403, { problem: messages.grantForbidden });
    if (result === "changed") return render(request, response, 409, { problem: messages.directoryEntryChanged });
    if (result === "invalid-location") return render(request, response, 422, { problem: messages.directoryReviewInvalidLocation });
    response.redirect(303, path + "?recorded=1");
  });
  router.use(failure);
  return router;
}
