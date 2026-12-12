import type { AdminServices } from "./admin-page.js";
import type { pageContext } from "./localization.js";
import { directoryReviewPages } from "./directory-review-pages.js";
import { grantPages } from "./grant-pages.js";
import { legacyReviewPages } from "./legacy-review-pages.js";
import metadata from "./locales.json" with { type: "json" };

const destinations = [
  { pagePath: "/admin/directory", create: directoryReviewPages },
  { pagePath: "/admin/legacy-claims", create: legacyReviewPages },
  { pagePath: "/admin/grants", create: grantPages },
] as const;

function localize(pagePath: typeof destinations[number]["pagePath"], locale: string) {
  return { pagePath, locale, path: "/" + locale + pagePath };
}

export type AdminDestination = ReturnType<typeof localize>;

export function createAdminPages(context: ReturnType<typeof pageContext>, services: AdminServices) {
  return destinations.map(({ pagePath, create }) =>
    create(context, services, localize(pagePath, context.locale.bcp47)));
}

export function adminRedirectUris(origin: string) {
  return metadata.locales.flatMap(({ bcp47 }) =>
    destinations.map(({ pagePath }) => origin + localize(pagePath, bcp47).path));
}
