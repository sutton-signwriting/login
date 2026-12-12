import { randomUUID } from "node:crypto";
import type { Database } from "./database.js";
import { countryCodePattern, subdivisionCodePattern } from "./places/reference.js";

export const directoryCategories = ["school", "university", "business", "place-of-interest"] as const;
type DirectoryCategory = typeof directoryCategories[number];

interface PublicDirectoryEntry {
  name: string;
  category: DirectoryCategory;
  country: string;
  region: string | null;
  description: string;
  website: string | null;
}

export class Directory {
  constructor(private readonly database: Database) {}

  async submit(submitterId: string, entry: PublicDirectoryEntry & { evidence: string | null }) {
    if (!countryCodePattern.test(entry.country) || (entry.region !== null && !subdivisionCodePattern.test(entry.region))) return;
    const id = randomUUID();
    // Check against one snapshot of the imported release and write in the same statement.
    // Keep historical place codes even if a later import retires them.
    const { rowCount } = await this.database.query(`
      INSERT INTO directory_entries (entry_id, submitter_id, name, category, country, region, description, website, evidence)
      SELECT $1, $2, $3, $4, c.code, $6, $7, $8, $9
      FROM place_countries AS c
      WHERE c.code = $5 AND (
        EXISTS (SELECT 1 FROM place_subdivisions AS s WHERE s.country = c.code AND s.code = $6)
        OR ($6 IS NULL AND NOT EXISTS (SELECT 1 FROM place_subdivisions AS s WHERE s.country = c.code))
      )
    `, [id, submitterId, entry.name, entry.category, entry.country, entry.region, entry.description, entry.website, entry.evidence]);
    if (rowCount === 1) return id;
  }

  async isPendingFor(id: string, submitterId: string) {
    const { rowCount } = await this.database.query(
      "SELECT 1 FROM directory_entries WHERE entry_id = $1 AND submitter_id = $2 AND status = 'pending'",
      [id, submitterId],
    );
    return rowCount === 1;
  }

  async published() {
    const { rows } = await this.database.query<PublicDirectoryEntry>(
      "SELECT name, category, country, region, description, website FROM public_directory_entries ORDER BY name",
    );
    return rows;
  }
}
