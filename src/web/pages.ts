import { fileURLToPath } from "node:url";
import { Router, type ErrorRequestHandler, type Request, type Response } from "express";
import nunjucks from "nunjucks";
import metadata from "./locales.json" with { type: "json" };
import arabic from "./messages/ar.json" with { type: "json" };
import english from "./messages/en.json" with { type: "json" };
import portuguese from "./messages/pt.json" with { type: "json" };
import brazilianPortuguese from "./messages/pt-BR.json" with { type: "json" };

import { Places } from "../places/reference.js";
import type { Accounts } from "../accounts/accounts.js";
import type { SendMail } from "../accounts/mail.js";
import { accountPages } from "./account-pages.js";
import { formToken, hasValidFormToken, parseForm } from "./form-protection.js";

const catalogs: Record<string, Partial<typeof english>> = {
  en: english,
  ar: arabic,
  pt: portuguese,
  "pt-BR": brazilianPortuguese,
};

const templates = new nunjucks.Environment(
  new nunjucks.FileSystemLoader(fileURLToPath(new URL("./views/", import.meta.url))),
  { autoescape: true },
);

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

export function createPages(places: Places, accounts: Accounts, origin: string | undefined, sendMail: SendMail) {
  const pages = Router();

  const pickerScript = fileURLToPath(new URL("./location-picker.js", import.meta.url));
  pages.get("/assets/location-picker.js", (_request, response) => response.sendFile(pickerScript));
  pages.get("/", (_request, response) => response.redirect(`/${metadata.defaultLocale}/`));

  for (const locale of metadata.locales) {
    const base = `/${locale.bcp47}`;
    const language = locale.bcp47.split("-")[0];
    const messages = { ...english, ...catalogs[language], ...catalogs[locale.code] };
    const context = { locale, locales: metadata.locales, base, messages };
    pages.get(`${base}/`, (_request, response) => {
      response.send(templates.render("home.njk", { ...context, pagePath: "/" }));
    });

    pages.use(base, accountPages(locale.bcp47, messages, (fields) =>
      templates.render("account.njk", { ...context, ...fields }), accounts, origin, sendMail));

    const locationPath = `${base}/location`;
    const locationContext = { ...context, pagePath: "/location", locationPath };
    const countryNames = new Intl.DisplayNames(locale.bcp47, { type: "region", fallback: "none" });
    const collator = new Intl.Collator(locale.bcp47);
    const byName = (a: { name: string }, b: { name: string }) => collator.compare(a.name, b.name);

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
        options = await places.picker(country, region);
      } catch {
        response.status(503).send(templates.render("location.njk", {
          ...locationContext, problem: messages.locationUnavailable,
        }));
        return;
      }

      const { selection, subdivisions } = options;
      const countries = options.countries.map(({ code, name }) => ({
        code, name: countryNames.of(code) ?? name,
      })).sort(byName);
      const suggested = locale.suggestedCountries
        .map((code) => countries.find((option) => option.code === code))
        .filter((option) => option !== undefined);
      const selectedCountry = countries.find((option) => option.code === selection.country);
      response.status(selection.valid ? 200 : 422).send(templates.render("location.njk", {
        ...locationContext, countries, subdivisions: subdivisions.sort(byName), selectedCountry,
        choosingCountry: !submitted ? country === undefined || !selection.valid : selection.field === "country",
        csrf: formToken(request, response),
        suggested: country === undefined && !submitted ? suggested : [],
        accepted: selection.valid && submitted,
        region: selection.valid ? selection.region : undefined,
        error: selection.valid ? undefined
          : selection.field === "country" ? messages.invalidCountry : messages.invalidRegion,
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
