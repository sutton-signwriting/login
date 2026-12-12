import { Router, urlencoded, type ErrorRequestHandler, type Request, type Response } from "express";
import type { Accounts } from "../accounts/accounts.js";
import { Directory, directoryCategories } from "../directory.js";
import { browserToken, formToken, hasValidFormToken, sessionCookie, uuid } from "./form-protection.js";
import { templates, type pageContext } from "./localization.js";
import type { localizedPlaceOptions } from "./place-options.js";

const parseSubmission = urlencoded({ extended: false, limit: "32kb" });
const limits = { name: 120, description: 500, website: 512, evidence: 1000 };

function textField(value: unknown) {
  if (value === undefined) return "";
  if (typeof value === "string" && !value.includes("\0")) return value.trim();
}

function exceedsLimit(value: string, limit: number) {
  return Array.from(value).length > limit;
}

function validPublicWebsite(value: string) {
  if (!value) return true;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password
      && /^https?:\/\//i.test(value);
  } catch {
    return false;
  }
}

export function directoryPages(context: ReturnType<typeof pageContext>, accounts: Accounts, directory: Directory,
  placeOptions: ReturnType<typeof localizedPlaceOptions>) {
  const router = Router();
  const { base, messages } = context;
  const listingPath = "/directory";
  const submitPath = listingPath + "/submit";
  const submissionsPath = listingPath + "/submissions";
  const confirmationPath = submissionsPath + "/:id";
  const editPath = confirmationPath + "/edit";
  const numberFormat = new Intl.NumberFormat(context.locale.bcp47);

  function withLimit(message: string, limit: number) {
    return message.replace("{limit}", numberFormat.format(limit));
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

  router.all([submitPath, submissionsPath, confirmationPath, editPath], async (request, response, next) => {
    response.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    const token = browserToken(request, sessionCookie);
    const accountId = token && await accounts.session(token);
    if (!accountId) return response.redirect(303, base + "/login");
    response.locals.accountId = accountId;
    next();
  });

  router.get(submitPath, async (request, response) => {
    renderSubmission(response, { ...await placeOptions(undefined, undefined), csrf: formToken(request, response) });
  });

  router.get(submissionsPath, async (_request, response) => {
    renderSubmissions(response, { entries: await directory.submissions(response.locals.accountId) });
  });

  router.get(confirmationPath, async (request, response) => {
    const id = uuid(request.params.id);
    const entry = id ? await directory.submission(id, response.locals.accountId) : undefined;
    if (!entry) return renderSubmissions(response.status(404), { problem: messages.directorySubmissionMissing });
    renderSubmissions(response, { entry }, submissionsPath + "/" + id);
  });

  router.all(editPath, async (request, response, next) => {
    const id = uuid(request.params.id);
    const entry = id ? await directory.submission(id, response.locals.accountId) : undefined;
    if (!entry?.editable) return renderSubmissions(response.status(404), { problem: messages.directorySubmissionMissing });
    response.locals.entry = entry;
    next();
  });

  router.get(editPath, async (request, response) => {
    const entry = response.locals.entry as NonNullable<Awaited<ReturnType<Directory["submission"]>>>;
    const options = await placeOptions(entry.country, entry.region ?? undefined);
    renderSubmission(response, {
      ...options, fields: entry, reason: entry.reason, revision: entry.revision, status: entry.status,
      csrf: formToken(request, response), region: options.selection.valid ? options.selection.region : undefined,
    }, submissionsPath + "/" + entry.entry_id + "/edit");
  });

  async function saveSubmission(request: Request, response: Response) {
    const current = response.locals.entry as Awaited<ReturnType<Directory["submission"]>>;
    const detailPath = current && submissionsPath + "/" + current.entry_id;
    const path = current ? detailPath + "/edit" : submitPath;
    if (!hasValidFormToken(request)) {
      return renderSubmission(response.status(403), { problem: messages.invalidRequest }, path);
    }
    if (current && (uuid(request.body.revision) !== current.revision || request.body.status !== current.status)) {
      return renderSubmissions(response.status(409), { problem: messages.directoryEntryChanged }, detailPath);
    }

    const { country, region, category, action } = request.body;
    const name = textField(request.body.name);
    const description = textField(request.body.description);
    const website = textField(request.body.website);
    const evidence = textField(request.body.evidence);
    const selectedCategory = directoryCategories.find(option => option === category);
    const fields = { name, category: selectedCategory, description, website, evidence };
    const csrf = formToken(request, response);
    const editFields = current && { revision: current.revision, status: current.status, reason: current.reason };

    if (action === "country") {
      const options = await placeOptions(country, undefined);
      const invalid = !options.selectedCountry;
      return renderSubmission(response.status(invalid ? 422 : 200), {
        ...options, fields, csrf, ...editFields, error: invalid ? messages.invalidCountry : undefined,
      }, path);
    }

    let error: string | undefined;
    if (!name || exceedsLimit(name, limits.name)) {
      error = withLimit(messages.directoryNameInvalid, limits.name);
    } else if (!selectedCategory) {
      error = messages.directoryCategoryInvalid;
    } else if (!description || exceedsLimit(description, limits.description)) {
      error = withLimit(messages.directoryDescriptionInvalid, limits.description);
    } else if (website === undefined || exceedsLimit(website, limits.website) || !validPublicWebsite(website)) {
      error = withLimit(messages.directoryWebsiteInvalid, limits.website);
    } else if (evidence === undefined || exceedsLimit(evidence, limits.evidence)) {
      error = withLimit(messages.directoryEvidenceInvalid, limits.evidence);
    } else {
      const regionCode = region === undefined || region === "" ? null : region;
      if (typeof country === "string" && (regionCode === null || typeof regionCode === "string")) {
        const proposal = {
          name, category: selectedCategory, country, region: regionCode, description, website: website || null,
          evidence: evidence || null,
        };
        const accountId = response.locals.accountId;
        if (current) {
          const result = await directory.revise(current.entry_id, accountId, current.revision, current.status, proposal);
          if (result === "saved") return response.redirect(303, base + detailPath);
          if (result === "changed") {
            return renderSubmissions(response.status(409), { problem: messages.directoryEntryChanged }, detailPath);
          }
        } else {
          const id = await directory.submit(accountId, proposal);
          if (id) return response.redirect(303, base + submissionsPath + "/" + id);
        }
      }
    }

    const options = await placeOptions(country, region);
    if (!error) {
      if (!options.selectedCountry) {
        error = messages.invalidCountry;
      } else {
        error = options.subdivisions.length ? messages.invalidRegion : messages.directoryRegionAbsent;
      }
    }
    renderSubmission(response.status(422), {
      ...options, fields, csrf, error, ...editFields,
      region: options.selection.valid ? options.selection.region : undefined,
    }, path);
  }
  router.post([submitPath, editPath], parseSubmission, saveSubmission);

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
