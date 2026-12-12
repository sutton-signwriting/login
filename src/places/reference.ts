import type { Pool } from "pg";

export const countryCodePattern = /^[A-Z]{2}$/;
export const subdivisionCodePattern = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;

export interface PlaceOption {
  code: string;
  name: string;
}

function countryCode(value: unknown) {
  return typeof value === "string" && countryCodePattern.test(value) ? value : null;
}

function checkSelection(country: unknown, region: unknown, knownCountry: boolean, matchingRegion: boolean) {
  const regionIsBlank = region === undefined || region === "";
  if (country === undefined || country === "") {
    if (regionIsBlank) return { valid: true } as const;
    return { valid: false, field: "region" } as const;
  }
  if (typeof country !== "string" || !knownCountry) {
    return { valid: false, field: "country" } as const;
  }
  if (regionIsBlank) return { valid: true, country } as const;
  if (typeof region === "string" && matchingRegion) return { valid: true, country, region } as const;
  return { valid: false, field: "region", country } as const;
}

export class Places {
  constructor(private readonly database: Pick<Pool, "query">) {}

  async picker(country: unknown, region: unknown) {
    const code = countryCode(country);
    // Read the selected country and its subdivisions in the same snapshot as the options.
    const { rows } = await this.database.query<PlaceOption & { subdivisions: PlaceOption[] | null }>(
      `SELECT code, name, CASE WHEN code = $1 THEN (
         SELECT json_agg(json_build_object('code', s.code, 'name', s.name))
         FROM place_subdivisions AS s WHERE s.country = place_countries.code
       ) END AS subdivisions
       FROM place_countries`,
      [code],
    );
    const selected = rows.find((option) => option.code === code);
    const subdivisions = selected?.subdivisions ?? [];
    return {
      countries: rows.map(({ code, name }) => ({ code, name })),
      subdivisions,
      selection: checkSelection(country, region, selected !== undefined,
        subdivisions.some((option) => option.code === region)),
    };
  }

  async validate(country: unknown, region: unknown) {
    const code = countryCode(country);
    if (!code) return checkSelection(country, region, false, false);

    const { rows: [place] } = await this.database.query<{ has_region: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM place_subdivisions WHERE country = place_countries.code AND code = $2
       ) AS has_region
       FROM place_countries WHERE code = $1`,
      [code, typeof region === "string" && subdivisionCodePattern.test(region) ? region : null],
    );
    return checkSelection(country, region, place !== undefined, place?.has_region === true);
  }
}
