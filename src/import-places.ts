import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { countryCodePattern, subdivisionCodePattern, type PlaceOption } from "./places/reference.js";

const countriesFile = "iso_3166-1.json";
const subdivisionsFile = "iso_3166-2.json";

async function readPlaces(directory: string) {
  const manifest = JSON.parse(await readFile(join(directory, "place-sources.json"), "utf8"));

  async function readList(file: string, key: string): Promise<unknown[]> {
    const bytes = await readFile(join(directory, file));
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== manifest.sha256?.[file]) throw new Error(`Checksum mismatch for ${file}.`);
    const list = JSON.parse(bytes.toString("utf8"))[key];
    if (!Array.isArray(list) || !list.length) throw new Error(`Missing records in ${file}.`);
    return list;
  }

  const [countryRows, subdivisionRows] = await Promise.all([
    readList(countriesFile, "3166-1"),
    readList(subdivisionsFile, "3166-2"),
  ]);
  function parseOptions(rows: unknown[], codeKey: string, pattern: RegExp): PlaceOption[] {
    const seen = new Set<string>();
    return rows.map((row) => {
      const record = row as Record<string, unknown> | null;
      const code = record?.[codeKey];
      const name = record?.name;
      if (typeof code !== "string" || !pattern.test(code) || seen.has(code) ||
          typeof name !== "string" || !name.trim()) {
        throw new Error(`Invalid or duplicate geographic record (${codeKey}: ${String(code)}).`);
      }
      seen.add(code);
      return { code, name };
    });
  }

  const countries = parseOptions(countryRows, "alpha_2", countryCodePattern);
  const countryCodes = new Set(countries.map(({ code }) => code));
  const subdivisions = parseOptions(subdivisionRows, "code", subdivisionCodePattern).map((option) => {
    const country = option.code.slice(0, 2);
    if (!countryCodes.has(country)) throw new Error(`Unknown country for subdivision ${option.code}.`);
    return { ...option, country };
  });
  return { countries, subdivisions };
}

async function importPlaces(directory: string) {
  const { countries, subdivisions } = await readPlaces(directory);
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5_000 });
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`
        SELECT pg_advisory_xact_lock(hashtext('login.import-places'));
        CREATE TABLE IF NOT EXISTS place_countries (
          code text PRIMARY KEY CHECK (code ~ '${countryCodePattern.source}'),
          name text NOT NULL CHECK (name <> '')
        );
        CREATE TABLE IF NOT EXISTS place_subdivisions (
          code text PRIMARY KEY CHECK (code ~ '${subdivisionCodePattern.source}'),
          country text NOT NULL REFERENCES place_countries(code) CHECK (country = left(code, 2)),
          name text NOT NULL CHECK (name <> '')
        );
        CREATE INDEX IF NOT EXISTS place_subdivisions_country_idx ON place_subdivisions(country);
      `);
      await client.query(`
        INSERT INTO place_countries (code, name)
        SELECT code, name FROM jsonb_to_recordset($1) AS source(code text, name text)
        ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name
      `, [JSON.stringify(countries)]);
      await client.query(`
        INSERT INTO place_subdivisions (code, name, country)
        SELECT code, name, country FROM jsonb_to_recordset($1) AS source(code text, name text, country text)
        ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name
      `, [JSON.stringify(subdivisions)]);
      await client.query("DELETE FROM place_subdivisions WHERE NOT (code = ANY($1))",
        [subdivisions.map(({ code }) => code)]);
      await client.query("DELETE FROM place_countries WHERE NOT (code = ANY($1))",
        [countries.map(({ code }) => code)]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }

  console.log(`Imported ${countries.length} countries and ${subdivisions.length} subdivisions.`);
}

try {
  await importPlaces(process.argv[2] ?? fileURLToPath(new URL("../../vendor/iso-codes/", import.meta.url)));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
