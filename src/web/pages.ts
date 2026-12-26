import { createAdminPages } from "./admin-destinations.js";
import { fileURLToPath } from "node:url";
import { static as serveStatic, Router, type ErrorRequestHandler, type Request, type Response } from "express";
import metadata from "./locales.json" with { type: "json" };
import { pageContext, templates } from "./localization.js";

import type { Directory } from "../directory.js";
import type { ActivityMap } from "../activity-map.js";
import { directoryPages } from "./directory-pages.js";
import { mapPage } from "./map-page.js";
import { Places } from "../places/reference.js";
import { localizedPlaceOptions, placeSelectionError } from "./place-options.js";
import { signWritingAssets } from "./signwriting-name.js";
import { accountPages, type AccountPageServices } from "./account-pages.js";
import { formToken, hasValidFormToken, parseForm } from "./form-protection.js";

const displayNameLimit = 80;

function handleOversizedForm(renderError: () => string): ErrorRequestHandler {
  return (error, _request, response, next) => {
    if (error.type !== "entity.too.large") {
      next(error);
      return;
    }
    response.set("Cache-Control", "no-store");
    response.status(413).send(renderError());
  };
}

export function createPages(places: Places, directory: Directory, activityMap: ActivityMap, services: AccountPageServices) {
  const { accounts, administration } = services;
  const pages = Router();
  const orbit = fileURLToPath(new URL("./views/orbit/", import.meta.url));
  pages.use("/assets/orbit", serveStatic(orbit));
  pages.get("/favicon.svg", (_request, response) => response.sendFile("favicon.svg", { root: orbit }));
  pages.get("/favicon.ico", (_request, response) => response.type("image/x-icon").sendFile("favicon.ico", { root: orbit }));
  pages.use("/assets/signwriting", signWritingAssets());

  const namesScript = fileURLToPath(new URL("../assistance-names.js", import.meta.url));
  pages.get("/assets/assistance-names.js", (_request, response) => response.sendFile(namesScript));
  const pickerScript = fileURLToPath(new URL("./location-picker.js", import.meta.url));
  pages.get("/assets/location-picker.js", (_request, response) => response.sendFile(pickerScript));
  const mapScript = fileURLToPath(new URL("./activity-map-picker.js", import.meta.url));
  pages.get("/assets/activity-map-picker.js", (_request, response) => response.sendFile(mapScript));
  pages.get("/", (_request, response) => response.redirect(`/${metadata.defaultLocale}/`));

  for (const locale of metadata.locales) {
    const base = `/${locale.bcp47}`;
    const context = pageContext(locale);
    const { messages } = context;
    pages.get(base + "/signed-out", (_req, res) => {
      res.send(templates.render("provider-logout.njk", { ...context, pagePath: "/signed-out", title: messages.signedOut }));
    });
    const placeOptions = localizedPlaceOptions(places, locale.bcp47);
    pages.get(base + "/map", mapPage(context, placeOptions, activityMap));
    pages.use(base, directoryPages(context, accounts, directory, placeOptions));
    const adminPages = administration
      ? createAdminPages(context, { accounts, ...administration, directory, placeOptions }) : [];
    for (const { router } of adminPages) pages.use(base, router);
    const adminLinks = adminPages.map(({ link, shortcut }) => ({ ...link, shortcut }));
    pages.use(base, accountPages(locale.bcp47, messages, fields => {
      const home = fields.pagePath === "/account" && !fields.problem;
      const logout = fields.pagePath === "/logout" && !fields.problem;
      const recovery = fields.pagePath === "/recovery-review" || fields.pagePath === "/verify-recovery-mailbox";
      const template = fields.pagePath === "/login" || fields.pagePath === "/signup" || fields.pagePath === "/reset-password" ? "login.njk"
        : fields.pagePath === "/profile" ? "profile.njk"
        : fields.pagePath === "/connect-signpuddle" ? "linked-identities.njk"
        : fields.pagePath === "/assist-signpuddle" ? "assistance.njk"
        : fields.pagePath === "/sessions" ? "sessions.njk"
        : fields.pagePath === "/change-password" ? "change-password.njk"
        : fields.pagePath === "/change-email" || fields.pagePath === "/verify-email-change" ? "change-email.njk"
        : fields.pagePath === "/forgot-password" ? "forgot-password.njk"
        : fields.pagePath === "/verify" ? "verify.njk"
        : recovery ? "lost-mailbox.njk"
        : logout ? "provider-logout.njk"
        : home ? "shortcuts.njk" : "account.njk";
      return templates.render(template, { ...context, ...fields });
    }, placeOptions, services, adminLinks));

    const locationPath = `${base}/location`;
    const locationContext = { ...context, pagePath: "/location", locationPath };

    async function renderLocation(request: Request, response: Response, country: unknown, region: unknown) {
      const submitted = request.method === "POST";
      response.set("Cache-Control", "no-store");
      if (submitted && !hasValidFormToken(request)) {
        response.status(403).send(templates.render("location.njk", {
          ...locationContext, problem: messages.invalidRequest,
        }));
        return;
      }

      let options;
      try {
        options = await placeOptions(country, region);
      } catch {
        response.status(503).send(templates.render("location.njk", {
          ...locationContext, problem: messages.locationUnavailable,
        }));
        return;
      }

      const { selection, countries } = options;
      const suggested = locale.suggestedCountries
        .map((code) => countries.find((option) => option.code === code))
        .filter((option) => option !== undefined);
      response.status(selection.valid ? 200 : 422).send(templates.render("location.njk", {
        ...locationContext, ...options,
        choosingCountry: !submitted ? country === undefined || !selection.valid : selection.field === "country",
        csrf: formToken(request, response),
        suggested: country === undefined && !submitted ? suggested : [],
        accepted: selection.valid && submitted,
        region: selection.valid ? selection.region : undefined,
        error: placeSelectionError(selection, messages),
      }));
    }

    pages.get(locationPath, (request, response) =>
      renderLocation(request, response, request.query.country, undefined));
    const oversizedLocation = handleOversizedForm(() => templates.render("location.njk", {
      ...locationContext, problem: messages.locationTooLarge,
    }));
    pages.post(locationPath, parseForm, oversizedLocation, (request: Request, response: Response) =>
      renderLocation(request, response, request.body?.country, request.body?.region));

    const formContext = { ...context, pagePath: "/form" };
    pages.get(`${base}/form`, (request, response) => {
      response.set("Cache-Control", "no-store");
      const csrf = formToken(request, response);
      response.send(templates.render("form.njk", { ...formContext, csrf }));
    });

    const oversizedDisplayName = handleOversizedForm(() => templates.render("form.njk", {
      ...formContext, retryMessage: messages.formTooLarge,
    }));

    pages.post(`${base}/form`, parseForm, oversizedDisplayName, (request: Request, response: Response) => {
      response.set("Cache-Control", "no-store");
      if (!hasValidFormToken(request)) {
        response.status(403).send(templates.render("form.njk", {
          ...formContext, retryMessage: messages.invalidRequest,
        }));
        return;
      }

      const submitted: unknown = request.body?.displayName;
      const displayName = typeof submitted === "string" ? submitted.trim() : "";
      let error: string | undefined;
      if (displayName.length === 0) {
        error = messages.nameRequired;
      } else if (Array.from(displayName).length > displayNameLimit) {
        const limit = new Intl.NumberFormat(locale.bcp47 === "ar" ? "ar-u-nu-arab" : locale.bcp47).format(displayNameLimit);
        error = messages.nameTooLong.replace("{limit}", limit);
      }
      if (error) {
        response.status(422).send(templates.render("form.njk", {
          ...formContext, csrf: formToken(request, response), displayName, error,
        }));
        return;
      }

      response.send(templates.render("form.njk", { ...formContext, accepted: true }));
    });
  }

  return pages;
}
