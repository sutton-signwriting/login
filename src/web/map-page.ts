import type { Request, Response } from "express";
import type { ActivityMap } from "../activity-map.js";
import { countryGeometry } from "../places/country-geometry.js";
import { templates, type pageContext } from "./localization.js";
import { type localizedPlaceOptions, placeSelectionError } from "./place-options.js";

export function mapPage(
  context: ReturnType<typeof pageContext>,
  placeOptions: ReturnType<typeof localizedPlaceOptions>,
  activityMap: ActivityMap,
) {
  const view = { ...context, pagePath: "/map" };
  return async (request: Request, response: Response) => {
    response.set("Cache-Control", "no-store");
    try {
      const [{ countries, subdivisions, selectedCountry, selection }, shades] = await Promise.all([
        placeOptions(request.query.country, request.query.region),
        activityMap.shades(),
      ]);
      const shadeFor = (code: string) => shades.get(code) ?? "neutral";
      const countryNames = new Map(countries.map(({ code, name }) => [code, name]));
      const shapes = countryGeometry.map(({ code, path, name }) => {
        const localizedName = code && countryNames.get(code);
        return {
          code, path, name: localizedName || name, selectable: Boolean(localizedName),
          shade: localizedName && code ? shadeFor(code) : "neutral",
        };
      });
      const region = selection.valid ? selection.region : undefined;
      const localeQuery = selectedCountry ? `?country=${selectedCountry.code}${region ? `&region=${region}` : ""}` : "";
      response.status(selection.valid ? 200 : 422).send(templates.render("map.njk", {
        ...view, shapes, countries, selectedCountry, region, localeQuery,
        countryShade: selectedCountry && shadeFor(selectedCountry.code),
        regions: subdivisions.map(option => ({ ...option, shade: shadeFor(option.code) })),
        error: placeSelectionError(selection, context.messages),
      }));
    } catch {
      response.status(503).send(templates.render("map.njk", { ...view, unavailable: true }));
    }
  };
}
