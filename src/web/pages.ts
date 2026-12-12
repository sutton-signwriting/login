import { fileURLToPath } from "node:url";
import { Router, urlencoded } from "express";
import nunjucks from "nunjucks";
import metadata from "./locales.json" with { type: "json" };
import arabic from "./messages/ar.json" with { type: "json" };
import english from "./messages/en.json" with { type: "json" };
import portuguese from "./messages/pt.json" with { type: "json" };
import brazilianPortuguese from "./messages/pt-BR.json" with { type: "json" };

import { formToken, hasValidFormToken } from "./form-protection.js";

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

export const pages = Router();
const parseForm = urlencoded({ extended: false, limit: "4kb" });

pages.get("/", (_request, response) => response.redirect(`/${metadata.defaultLocale}/`));

for (const locale of metadata.locales) {
  const base = `/${locale.bcp47}`;
  const language = locale.bcp47.split("-")[0];
  const messages = { ...english, ...catalogs[language], ...catalogs[locale.code] };
  const context = { locale, locales: metadata.locales, base, messages };
  pages.get(`${base}/`, (_request, response) => {
    response.send(templates.render("home.njk", { ...context, pagePath: "/" }));
  });

  const formContext = { ...context, pagePath: "/form" };
  pages.get(`${base}/form`, (request, response) => {
    response.set("Cache-Control", "no-store");
    const csrf = formToken(request, response);
    response.send(templates.render("form.njk", { ...formContext, csrf }));
  });

  pages.post(`${base}/form`, parseForm, (request, response) => {
    response.set("Cache-Control", "no-store");
    if (!hasValidFormToken(request)) {
      response.status(403).send(templates.render("form.njk", {
        ...formContext, invalidRequest: true,
      }));
      return;
    }

    const submitted: unknown = request.body?.displayName;
    const displayName = typeof submitted === "string" ? submitted.trim() : "";
    const error = displayName.length === 0 ? messages.nameRequired
      : Array.from(displayName).length > 80 ? messages.nameTooLong
      : undefined;
    if (error) {
      response.status(422).send(templates.render("form.njk", {
        ...formContext, csrf: formToken(request, response), displayName, error,
      }));
      return;
    }

    response.send(templates.render("form.njk", { ...formContext, accepted: true }));
  });
}
