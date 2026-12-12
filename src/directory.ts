import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { coversSite, type ActingSession, type DelegatedGrants } from "./delegated-grants.js";
import { exceedsLimit, textField } from "./form-text.js";
import { countryCodePattern, subdivisionCodePattern } from "./places/reference.js";
import { covers, type Geography, type SiteGrant } from "./site-grants.js";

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

type Proposal = PublicDirectoryEntry & { evidence: string | null };
type DirectoryRevision = Proposal & { entry_id: string; revision: string };
export const directoryOutcomes = ["approved", "changes-requested", "rejected"] as const;
type Decision = { id: string; revision: string; outcome: typeof directoryOutcomes[number]; reason: string | null };
export type DirectorySubmission = DirectoryRevision & {
  status: "pending" | Decision["outcome"];
  editable: boolean;
  reason: string | null;
};

const publicFields = "name, category, country, region, description, website";
const editable = `(status <> 'rejected' OR EXISTS (
  SELECT 1 FROM directory_publications AS p WHERE p.entry_id = directory_entries.entry_id
))`;

export const directoryLimits = { name: 120, description: 500, website: 512, evidence: 1000 };

function validPublicWebsite(value: string) {
  if (!value) return true;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password
      && /^https?:\/\//i.test(value);
  } catch {
    return false;
  }
}

type DirectoryFields = Partial<Record<keyof Proposal, unknown>>;

export function directoryFields(input: DirectoryFields) {
  return {
    name: textField(input.name),
    category: directoryCategories.find(option => option === input.category),
    description: textField(input.description),
    website: textField(input.website),
    evidence: textField(input.evidence),
    country: input.country,
    region: input.region,
  };
}

type LocationError = "country" | "region" | "region-absent";
export type DirectoryError = keyof typeof directoryLimits | "category" | LocationError;
type SaveResult = { saved: true; id: string } | { saved: false; error: DirectoryError | "changed" };

type Edit = { current: DirectorySubmission; revision: string | undefined; status: unknown };

export function canRevise({ current, revision, status }: Edit) {
  return current.editable && current.revision === revision && current.status === status;
}

function validateProposal(fields: DirectoryFields): Proposal | DirectoryError {
  const { name, category, description, website, evidence, country } = directoryFields(fields);
  if (!name || exceedsLimit(name, directoryLimits.name)) return "name";
  if (!category) return "category";
  if (!description || exceedsLimit(description, directoryLimits.description)) return "description";
  if (website === undefined || exceedsLimit(website, directoryLimits.website) || !validPublicWebsite(website)) {
    return "website";
  }
  if (evidence === undefined || exceedsLimit(evidence, directoryLimits.evidence)) return "evidence";
  if (typeof country !== "string" || !countryCodePattern.test(country)) return "country";

  // Keep malformed input distinct from an omitted subdivision without binding unsafe text.
  const malformedRegion = "";
  const region = fields.region === undefined || fields.region === "" ? null
    : typeof fields.region === "string" && subdivisionCodePattern.test(fields.region) ? fields.region : malformedRegion;
  return { name, category, country, region, description, website: website || null, evidence: evidence || null };
}

function locationError(country: string, region: string) {
  return `CASE
    WHEN NOT EXISTS (SELECT 1 FROM place_countries WHERE code = ${country}) THEN 'country'
    WHEN EXISTS (SELECT 1 FROM place_subdivisions WHERE country = ${country} AND code = ${region}) THEN NULL
    WHEN EXISTS (SELECT 1 FROM place_subdivisions WHERE country = ${country}) THEN 'region'
    WHEN ${region}::text IS NOT NULL THEN 'region-absent'
  END`;
}

export class Directory {
  constructor(private readonly database: Pool, private readonly grants: DelegatedGrants,
    private readonly site: string, private readonly now: () => Date) {}

  readonly authorized = (admins: SiteGrant[]) => {
    return admins.some(grant => grant.role === "admin" && coversSite(grant, this.site));
  };

  private canReview(admins: SiteGrant[], { country, region }: PublicDirectoryEntry) {
    const place: Geography = region ? { scope: "region", country, region } : { scope: "country", country };
    return admins.some(grant => coversSite(grant, this.site) && covers(grant, "admin", place));
  }

  async save(submitterId: string, fields: DirectoryFields, edit?: Edit): Promise<SaveResult> {
    if (edit && !canRevise(edit)) return { saved: false, error: "changed" };
    const proposal = validateProposal(fields);
    if (typeof proposal === "string") return { saved: false, error: proposal };
    const { name, category, country, region, description, website, evidence } = proposal;
    const current = edit?.current;
    if (current?.status === "approved" && current.name === name && current.category === category
      && current.country === country && current.region === region && current.description === description
      && current.website === website && current.evidence === evidence) {
      return { saved: true, id: current.entry_id };
    }

    const id = current?.entry_id ?? randomUUID();
    const values = [id, submitterId, name, category, country, region, description, website, evidence];
    if (current) values.push(current.revision, current.status);
    const write = current ? `
      UPDATE directory_entries SET name = $3, category = $4, country = $5, region = $6, description = $7,
        website = $8, evidence = $9, status = 'pending', revision = gen_random_uuid()
      WHERE entry_id = $1 AND submitter_id = $2 AND revision = $10 AND status = $11 AND ${editable}
        AND (SELECT error FROM location) IS NULL` : `
      INSERT INTO directory_entries (entry_id, submitter_id, name, category, country, region, description, website, evidence)
      SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9 FROM location WHERE error IS NULL`;

    // Classify the location against the same imported release that gates the write.
    const { rows: [result] } = await this.database.query<{ error: LocationError | null; saved: boolean }>(`
      WITH location AS (SELECT ${locationError("$5", "$6")} AS error),
        written AS (${write} RETURNING entry_id)
      SELECT error, EXISTS (SELECT 1 FROM written) AS saved FROM location
    `, values);
    if (result.saved) return { saved: true, id };
    if (current && result.error) {
      const latest = await this.submission(id, submitterId);
      if (!latest || !canRevise({ current: latest, revision: current.revision, status: current.status })) {
        return { saved: false, error: "changed" };
      }
    }
    return { saved: false, error: result.error ?? "changed" };
  }

  async submissions(submitterId: string) {
    const { rows } = await this.database.query<Pick<DirectorySubmission, "entry_id" | "name" | "status">>(
      "SELECT entry_id, name, status FROM directory_entries WHERE submitter_id = $1 ORDER BY name, entry_id",
      [submitterId]);
    return rows;
  }

  async submission(id: string, submitterId: string) {
    const { rows: [entry] } = await this.database.query<DirectorySubmission>(`
      SELECT entry_id, revision, status, ${publicFields}, evidence, ${editable} AS editable,
        (SELECT reason FROM directory_reviews AS r
          WHERE r.entry_id = directory_entries.entry_id AND r.revision = directory_entries.revision
            AND r.outcome = 'changes-requested') AS reason
      FROM directory_entries WHERE entry_id = $1 AND submitter_id = $2
    `, [id, submitterId]);
    return entry;
  }

  async pending(session: ActingSession) {
    return this.grants.review(session, this.authorized, async (db, admins) => {
      const { rows } = await db.query<DirectoryRevision>(`SELECT entry_id, revision, ${publicFields}, evidence
        FROM directory_entries WHERE status = 'pending' ORDER BY name, entry_id`);
      return rows.filter(entry => this.canReview(admins, entry));
    });
  }

  async decide(session: ActingSession, decision: Decision) {
    return this.grants.review(session, this.authorized, async (db, admins) => {
      const { rows: [entry] } = await db.query<DirectoryRevision>(`SELECT entry_id, revision, ${publicFields}, evidence
        FROM directory_entries WHERE entry_id = $1 AND revision = $2 AND status = 'pending' FOR UPDATE`,
      [decision.id, decision.revision]);
      if (!entry) return "changed";
      if (!this.canReview(admins, entry)) return "forbidden";

      // Hold the current geographic release through the decision.
      await db.query("SELECT pg_advisory_xact_lock_shared(hashtext('login.import-places'))");
      const { rows: [location] } = await db.query<{ valid: boolean }>(`SELECT ${locationError("$1", "$2")} IS NULL AS valid`,
        [entry.country, entry.region]);
      if (!location.valid) return "invalid-location";

      const writeAfterAuthentication = async () => {
        await db.query(`INSERT INTO directory_reviews (entry_id, revision, reviewer_id, outcome, reason, recorded_at)
          VALUES ($1, $2, $3, $4, $5, $6)`,
        [entry.entry_id, entry.revision, session.accountId, decision.outcome, decision.reason, this.now()]);
        if (decision.outcome === "approved") {
          await db.query(`INSERT INTO directory_publications (entry_id, ${publicFields})
            SELECT entry_id, ${publicFields} FROM directory_entries WHERE entry_id = $1
            ON CONFLICT (entry_id) DO UPDATE SET (${publicFields}) =
              (EXCLUDED.name, EXCLUDED.category, EXCLUDED.country, EXCLUDED.region, EXCLUDED.description, EXCLUDED.website)`,
          [entry.entry_id]);
        }
        await db.query("UPDATE directory_entries SET status = $2 WHERE entry_id = $1", [entry.entry_id, decision.outcome]);
        return "recorded" as const;
      };
      return { writeAfterAuthentication };
    });
  }

  async published() {
    const { rows } = await this.database.query<PublicDirectoryEntry>(
      "SELECT name, category, country, region, description, website FROM public_directory_entries ORDER BY name",
    );
    return rows;
  }
}
