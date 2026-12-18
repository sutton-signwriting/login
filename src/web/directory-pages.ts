import { signInPath } from "./login-task.js";
import { Router, urlencoded, type ErrorRequestHandler, type Request, type Response } from "express";
import type { Accounts } from "../accounts/accounts.js";
import {
  canRevise, directoryCategories, directoryFields, directoryLimits, type Directory, type DirectoryError, type DirectorySubmission,
} from "../directory.js";
import { browserToken, formToken, hasValidFormToken, sessionCookie, uuid } from "./form-protection.js";
import { templates, type pageContext } from "./localization.js";
import type { localizedPlaceOptions } from "./place-options.js";

const parseSubmission = urlencoded({ extended: false, limit: "32kb" });

export function directoryPages(context: ReturnType<typeof pageContext>, accounts: Accounts, directory: Directory,
  placeOptions: ReturnType<typeof localizedPlaceOptions>) {
  const router = Router();
  const { base, messages } = context;
  const listingPath = "/directory";
  const submitPath = listingPath + "/submit";
  const submissionsPath = listingPath + "/submissions";
  const detailRoute = submissionsPath + "/:id";
  const editRoute = detailRoute + "/edit";
  const numberFormat = new Intl.NumberFormat(context.locale.bcp47);

  function withLimit(message: string, limit: number) {
    return message.replace("{limit}", numberFormat.format(limit));
  }

  function errorMessage(error: DirectoryError) {
    switch (error) {
      case "name": return withLimit(messages.directoryNameInvalid, directoryLimits.name);
      case "category": return messages.directoryCategoryInvalid;
      case "description": return withLimit(messages.directoryDescriptionInvalid, directoryLimits.description);
      case "website": return withLimit(messages.directoryWebsiteInvalid, directoryLimits.website);
      case "evidence": return withLimit(messages.directoryEvidenceInvalid, directoryLimits.evidence);
      case "country": return messages.invalidCountry;
      case "region": return messages.invalidRegion;
      case "region-absent": return messages.directoryRegionAbsent;
    }
  }

  function renderSubmission(response: Response, fields: Record<string, unknown>, path = submitPath) {
    const revising = path !== submitPath;
    response.send(templates.render("directory-submission.njk", {
      ...context, pagePath: path, title: revising ? messages.directoryEdit : messages.directorySubmit,
      submitLabel: revising ? messages.directoryResubmit : messages.directorySubmit,
      categories: directoryCategories, ...fields,
    }));
  }

  function renderSubmissions(response: Response, fields: Record<string, unknown>, pagePath = submissionsPath) {
    response.send(templates.render("directory-submissions.njk", {
      ...context, pagePath, title: messages.directoryMyEntries, ...fields,
    }));
  }

  router.get(listingPath, async (_request, response) => {
    response.send(templates.render("directory.njk", {
      ...context, pagePath: listingPath, title: messages.directory, entries: await directory.published(),
    }));
  });

  router.all([submitPath, submissionsPath, detailRoute, editRoute], async (request, response, next) => {
    response.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    const token = browserToken(request, sessionCookie);
    const accountId = token && await accounts.session(token);
    if (!accountId) return response.redirect(303, signInPath(base, request.path));
    response.locals.accountId = accountId;
    next();
  });

  router.get(submitPath, async (request, response) => {
    renderSubmission(response, { ...await placeOptions(undefined, undefined), csrf: formToken(request, response) });
  });

  router.get(submissionsPath, async (_request, response) => {
    renderSubmissions(response, { entries: await directory.submissions(response.locals.accountId) });
  });

  router.all([detailRoute, editRoute], async (request, response, next) => {
    const id = uuid(request.params.id);
    const entry = id ? await directory.submission(id, response.locals.accountId) : undefined;
    if (!entry) return renderSubmissions(response.status(404), { problem: messages.directorySubmissionMissing });
    response.locals.entry = entry;
    next();
  });

  router.get(detailRoute, (_request, response) => {
    const entry: DirectorySubmission = response.locals.entry;
    renderSubmissions(response, { entry }, submissionsPath + "/" + entry.entry_id);
  });

  router.get(editRoute, async (request, response) => {
    const entry: DirectorySubmission = response.locals.entry;
    const detailPath = submissionsPath + "/" + entry.entry_id;
    if (!entry.editable) {
      return renderSubmissions(response.status(404), { problem: messages.directorySubmissionMissing }, detailPath);
    }
    const options = await placeOptions(entry.country, entry.region ?? undefined);
    renderSubmission(response, {
      ...options, fields: entry, reason: entry.reason, revision: entry.revision, status: entry.status,
      csrf: formToken(request, response), region: options.selection.valid ? options.selection.region : undefined,
    }, detailPath + "/edit");
  });

  async function saveSubmission(request: Request, response: Response) {
    const current: DirectorySubmission | undefined = response.locals.entry;
    const detailPath = current && submissionsPath + "/" + current.entry_id;
    const path = current ? detailPath + "/edit" : submitPath;
    if (!hasValidFormToken(request)) {
      return renderSubmission(response.status(403), { problem: messages.invalidRequest }, path);
    }
    const edit = current && { current, revision: uuid(request.body.revision), status: request.body.status };
    const { country, region, action } = request.body;
    function changed() {
      return renderSubmissions(response.status(409), { problem: messages.directoryEntryChanged }, detailPath);
    }
    const csrf = formToken(request, response);
    const editFields = current && { revision: current.revision, status: current.status, reason: current.reason };

    if (action === "country") {
      if (edit && !canRevise(edit)) return changed();
      const options = await placeOptions(country, undefined);
      const invalid = !options.selectedCountry;
      return renderSubmission(response.status(invalid ? 422 : 200), {
        ...options, fields: directoryFields(request.body), csrf, ...editFields, error: invalid ? messages.invalidCountry : undefined,
      }, path);
    }

    const result = await directory.save(response.locals.accountId, request.body, edit);
    if (result.saved) return response.redirect(303, base + submissionsPath + "/" + result.id);
    if (result.error === "changed") return changed();

    const options = await placeOptions(country, region);
    renderSubmission(response.status(422), {
      ...options, fields: directoryFields(request.body), csrf, error: errorMessage(result.error), ...editFields,
      region: options.selection.valid ? options.selection.region : undefined,
    }, path);
  }
  router.post([submitPath, editRoute], parseSubmission, saveSubmission);

  const failure: ErrorRequestHandler = (error, request, response, _next) => {
    if (error.type === "entity.too.large") {
      return renderSubmission(response.status(413), { problem: messages.accountFormTooLarge });
    }
    response.set("Cache-Control", "no-store");
    if (request.path.toLowerCase().replace(/\/$/, "") === listingPath) {
      return response.status(503).send(templates.render("directory.njk", {
        ...context, pagePath: listingPath, title: messages.directory, problem: messages.directoryUnavailable,
      }));
    }
    renderSubmission(response.status(503), { problem: messages.directoryUnavailable });
  };
  router.use(failure);

  return router;
}
