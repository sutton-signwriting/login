import type { Pool } from "pg";

export const countryCodePattern = /^[A-Z]{2}$/;
export const subdivisionCodePattern = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;

export interface PlaceOption {
  code: string;
  name: string;
}

export class Places {
  constructor(private readonly database: Pick<Pool, "query">) {}

  async countries() {
    const { rows } = await this.database.query<PlaceOption>(
      "SELECT code, name FROM place_countries",
    );
    return rows;
  }

  async subdivisions(country: string) {
    const { rows } = await this.database.query<PlaceOption>(
      "SELECT code, name FROM place_subdivisions WHERE country = $1",
      [country],
    );
    return rows;
  }

  async validate(country: unknown, region: unknown) {
    if (country === undefined || country === "") {
      if (region === undefined || region === "") return { valid: true } as const;
      return { valid: false, field: "region" } as const;
    }
    if (typeof country !== "string" || !countryCodePattern.test(country)) {
      return { valid: false, field: "country" } as const;
    }

    const { rows: [place] } = await this.database.query<{ has_region: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM place_subdivisions WHERE country = place_countries.code AND code = $2
       ) AS has_region
       FROM place_countries WHERE code = $1`,
      [country, typeof region === "string" && subdivisionCodePattern.test(region) ? region : null],
    );
    if (!place) return { valid: false, field: "country" } as const;
    if (region === undefined || region === "") return { valid: true, country } as const;
    if (typeof region === "string" && place.has_region) return { valid: true, country, region } as const;
    return { valid: false, field: "region", country } as const;
  }
}
