import type english from "./messages/en.json";
import type { Places } from "../places/reference.js";

export function localizedPlaceOptions(places: Places, locale: string) {
  const countryNames = new Intl.DisplayNames(locale, { type: "region", fallback: "none" });
  const collator = new Intl.Collator(locale);
  const byName = (a: { name: string }, b: { name: string }) => collator.compare(a.name, b.name);

  return async (country: unknown, region: unknown) => {
    const options = await places.picker(country, region);
    const countries = options.countries.map(({ code, name }) => ({
      code, name: countryNames.of(code) ?? name,
    })).sort(byName);
    return {
      countries,
      subdivisions: options.subdivisions.sort(byName),
      selectedCountry: countries.find(({ code }) => code === options.selection.country),
      selection: options.selection,
    };
  };
}

export function placeSelectionError(selection: Awaited<ReturnType<Places["picker"]>>["selection"], messages: typeof english) {
  if (!selection.valid) return selection.field === "country" ? messages.invalidCountry : messages.invalidRegion;
}
