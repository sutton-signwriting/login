import { fileURLToPath } from "node:url";
import nunjucks from "nunjucks";
import metadata from "./locales.json" with { type: "json" };
import arabic from "./messages/ar.json" with { type: "json" };
import english from "./messages/en.json" with { type: "json" };
import portuguese from "./messages/pt.json" with { type: "json" };
import brazilianPortuguese from "./messages/pt-BR.json" with { type: "json" };

const catalogs: Record<string, Partial<typeof english>> = {
  en: english,
  ar: arabic,
  pt: portuguese,
  "pt-BR": brazilianPortuguese,
};

export const templates = new nunjucks.Environment(
  new nunjucks.FileSystemLoader(fileURLToPath(new URL("./views/", import.meta.url))),
  { autoescape: true },
);

export const uiLocaleCookie = "__Host-login-ui";

export function selectLocale(preferences: unknown) {
  for (const tag of String(preferences ?? "").toLowerCase().split(/\s+/)) {
    const exact = metadata.locales.find(locale => locale.bcp47.toLowerCase() === tag);
    const locale = exact ?? metadata.locales.find(locale => locale.bcp47 === tag.split("-")[0]);
    if (locale) return locale;
  }
  return metadata.locales.find(locale => locale.bcp47 === metadata.defaultLocale)!;
}

export function pageContext(locale: typeof metadata.locales[number]) {
  const language = locale.bcp47.split("-")[0];
  return { locale, locales: metadata.locales, base: "/" + locale.bcp47,
    messages: { ...english, ...catalogs[language], ...catalogs[locale.code] } };
}
