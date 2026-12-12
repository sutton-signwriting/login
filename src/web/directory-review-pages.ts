import { urlencoded } from "express";
import { directoryOutcomes } from "../directory.js";
import type { AdminDestination } from "./admin-destinations.js";
import { adminPage, type AdminServices } from "./admin-page.js";
import { uuid } from "./form-protection.js";
import { exceedsLimit, textField } from "../form-text.js";
import type { pageContext } from "./localization.js";

const parseDecision = urlencoded({ extended: false, limit: "16kb" });

export function directoryReviewPages(context: ReturnType<typeof pageContext>, services: AdminServices,
  destination: AdminDestination) {
  const { pagePath } = destination;
  const { directory } = services;
  const { messages } = context;
  const { link, router, render, reviewQueue, path, authorize, failure } = adminPage(context, services, destination,
    "directory-reviews.njk", messages.directoryReviews, directory.authorized, parseDecision);

  reviewQueue("entries", session => directory.pending(session));
  router.post(pagePath, async (request, response) => {
    const id = uuid(request.body?.entryId);
    const revision = uuid(request.body?.revision);
    const outcome = directoryOutcomes.find(value => value === request.body?.outcome);
    const reason = textField(request.body?.reason);
    if (!id || !revision || !outcome || reason === undefined || exceedsLimit(reason, 1000)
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
  return { router, link };
}
