import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { inTransaction } from "./database.js";
import { coversSite, type ActingSession, type DelegatedGrants } from "./delegated-grants.js";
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
type PendingEntry = Proposal & { entry_id: string; revision: string };
export const directoryOutcomes = ["approved", "changes-requested", "rejected"] as const;
type Decision = { id: string; revision: string; outcome: typeof directoryOutcomes[number]; reason: string | null };
type Submission = PendingEntry & { status: "pending" | Decision["outcome"]; editable: boolean; reason: string | null };

const publicFields = "name, category, country, region, description, website";
const editable = `(status <> 'rejected' OR EXISTS (
  SELECT 1 FROM directory_publications AS p WHERE p.entry_id = directory_entries.entry_id
))`;

function validLocation(country: string, region: string) {
  return `EXISTS (
  SELECT 1 FROM place_countries AS c WHERE c.code = ${country} AND (
    EXISTS (SELECT 1 FROM place_subdivisions AS s WHERE s.country = c.code AND s.code = ${region})
    OR (${region}::text IS NULL AND NOT EXISTS (SELECT 1 FROM place_subdivisions AS s WHERE s.country = c.code))
  )
)`;
}

function validPlaceCodes({ country, region }: Proposal) {
  return countryCodePattern.test(country) && (region === null || subdivisionCodePattern.test(region));
}

export class Directory {
  constructor(private readonly database: Pool, private readonly grants: DelegatedGrants,
    private readonly site: string, private readonly now: () => Date) {}

  authorized(admins: SiteGrant[]) {
    return admins.some(grant => grant.role === "admin" && coversSite(grant, this.site));
  }

  private canReview(admins: SiteGrant[], { country, region }: PublicDirectoryEntry) {
    const place: Geography = region ? { scope: "region", country, region } : { scope: "country", country };
    return admins.some(grant => coversSite(grant, this.site) && covers(grant, "admin", place));
  }

  async submit(submitterId: string, entry: Proposal) {
    if (!validPlaceCodes(entry)) return;
    const id = randomUUID();
    // Check against one snapshot of the imported release and write in the same statement.
    // Keep historical place codes even if a later import retires them.
    const { rowCount } = await this.database.query(`
      INSERT INTO directory_entries (entry_id, submitter_id, name, category, country, region, description, website, evidence)
      SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9 WHERE ${validLocation("$5", "$6")}
    `, [id, submitterId, entry.name, entry.category, entry.country, entry.region, entry.description, entry.website, entry.evidence]);
    if (rowCount === 1) return id;
  }

  async submissions(submitterId: string) {
    const { rows } = await this.database.query<Pick<Submission, "entry_id" | "name" | "status">>(
      "SELECT entry_id, name, status FROM directory_entries WHERE submitter_id = $1 ORDER BY name, entry_id",
      [submitterId]);
    return rows;
  }

  async submission(id: string, submitterId: string) {
    const { rows: [entry] } = await this.database.query<Submission>(`
      SELECT entry_id, revision, status, ${publicFields}, evidence, ${editable} AS editable,
        (SELECT reason FROM directory_reviews AS r
          WHERE r.entry_id = directory_entries.entry_id AND r.revision = directory_entries.revision
            AND r.outcome = 'changes-requested') AS reason
      FROM directory_entries WHERE entry_id = $1 AND submitter_id = $2
    `, [id, submitterId]);
    return entry;
  }

  async revise(id: string, submitterId: string, revision: string, status: string, entry: Proposal) {
    if (!validPlaceCodes(entry)) return "invalid-location";
    const { rowCount } = await this.database.query(`
      UPDATE directory_entries SET name = $3, category = $4, country = $5, region = $6, description = $7,
        website = $8, evidence = $9, status = 'pending', revision = gen_random_uuid()
      WHERE entry_id = $1 AND submitter_id = $2 AND revision = $10 AND status = $11
        AND ${editable} AND ${validLocation("$5", "$6")}
    `, [id, submitterId, entry.name, entry.category, entry.country, entry.region, entry.description,
      entry.website, entry.evidence, revision, status]);
    if (rowCount === 1) return "saved";
    const current = await this.submission(id, submitterId);
    return current?.editable && current.revision === revision && current.status === status ? "invalid-location" : "changed";
  }

  async pending(admins: SiteGrant[]) {
    const { rows } = await this.database.query<PendingEntry>(`SELECT entry_id, revision, ${publicFields}, evidence
      FROM directory_entries WHERE status = 'pending' ORDER BY name, entry_id`);
    return rows.filter(entry => this.canReview(admins, entry));
  }

  async decide(session: ActingSession, decision: Decision) {
    return inTransaction(this.database, async db => {
      // Serialize with the same grant writers as the other administration pages.
      await db.query("LOCK TABLE web_site_grants IN SHARE MODE");
      const { rows: [entry] } = await db.query<PendingEntry>(`SELECT entry_id, revision, ${publicFields}, evidence
        FROM directory_entries WHERE entry_id = $1 AND revision = $2 AND status = 'pending' FOR UPDATE`,
      [decision.id, decision.revision]);
      if (!entry) return "changed";
      if (!this.canReview(await this.grants.adminGrants(session.accountId, db), entry)) return "forbidden";

      // Hold the current geographic release through the decision.
      await db.query("SELECT pg_advisory_xact_lock_shared(hashtext('login.import-places'))");
      const { rows: [location] } = await db.query<{ valid: boolean }>(`SELECT ${validLocation("$1", "$2")} AS valid`,
        [entry.country, entry.region]);
      if (!location.valid) return "invalid-location";
      if (!await this.grants.recent(session, db)) return "reauthenticate";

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
      return "recorded";
    });
  }

  async published() {
    const { rows } = await this.database.query<PublicDirectoryEntry>(
      "SELECT name, category, country, region, description, website FROM public_directory_entries ORDER BY name",
    );
    return rows;
  }
}
