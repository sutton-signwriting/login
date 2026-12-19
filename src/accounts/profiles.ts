import type { Pool } from "pg";
import { lockLiveSession, type AccountSession } from "./accounts.js";
import { linkedHandles, lockHandles, needsHandleReview, type HandleOwnership } from "./handles.js";
import { lockLegacyMembership } from "./legacy-claims.js";
import { inTransaction, type Database } from "../database.js";

export interface ProfileFields {
  username: string | null;
  display_name: string | null;
  signwriting_name: string | null;
  preferred_locale: string;
  preferred_sign_languages: string[];
  country: string | null;
  region: string | null;
  share_display_name: boolean;
  share_sign_languages: boolean;
  share_location: boolean;
}

interface Profile extends ProfileFields {
  verified_email: string;
  profile_completed: boolean;
}

export function validDisplayName(name: string) {
  return name.length > 0 && !/[\0\uD800-\uDFFF]/u.test(name) && Array.from(name).length <= 80;
}

// Treat non-ASCII text on either side of @ conservatively, including symbols
// in internationalized addresses. Allow standalone and bracketed @handles.
export function eligibleLookupDisplayName(name: string | null) {
  const address = /(?:[^\s()<>[\]:;@\\,"]|"[^"]*")@(?:[a-zA-Z0-9]|\[|[^\p{ASCII}\s])/u;
  return name && address.test(name) ? null : name;
}

export function sharedProfile(profile: ProfileFields) {
  return {
    displayName: profile.share_display_name ? profile.display_name : null,
    signLanguages: profile.share_sign_languages ? profile.preferred_sign_languages : [],
    country: profile.share_location ? profile.country : null,
    region: profile.share_location ? profile.region : null,
  };
}

// Earlier forms accepted arbitrary names. Leave uncertain matches for the holder to resolve.
const previousNames = new Map([["ASL", "ase"], ["Libras", "bzs"]]);

export class Profiles {
  constructor(private readonly pool: Pool, private readonly now: () => Date) {}

  async get(accountId: string, db: Database = this.pool) {
    const { rows: [profile] } = await db.query<Profile>(`
      SELECT verified_email, username, display_name, signwriting_name, preferred_locale, preferred_sign_languages,
        country, region, share_display_name, share_sign_languages, share_location, profile_completed
      FROM global_accounts WHERE account_id = $1
    `, [accountId]);
    if (profile) {
      profile.preferred_sign_languages = [...new Set(profile.preferred_sign_languages.map(name => previousNames.get(name) ?? name))];
    }
    return profile;
  }

  async handleChoices(accountId: string) {
    const handleChoices = await linkedHandles(this.pool, accountId);
    const active = await this.pool.query("SELECT FROM historical_handle_collisions WHERE account_id = $1 LIMIT 1", [accountId]);
    return { handleChoices, activeCollision: !!active.rowCount };
  }

  async skip(accountId: string) {
    await this.pool.query("UPDATE global_accounts SET profile_completed = true WHERE account_id = $1", [accountId]);
  }

  async save({ id: accountId, token }: AccountSession, fields: ProfileFields, updateLocation: boolean) {
    try {
      return await inTransaction(this.pool, async db => {
        const { rows: [current] } = await db.query<{ username: string | null }>(
          "SELECT username FROM global_accounts WHERE account_id = $1 FOR NO KEY UPDATE", [accountId]);
        if (!current) return "stale";
        const selecting = fields.username && fields.username !== current.username;
        if (selecting) await lockLegacyMembership(db);
        // Lock both ends of a switch in a stable order, including a handle being cleared.
        await lockHandles(db, [current.username, fields.username]);
        if (!await lockLiveSession(db, token, accountId, this.now)) return "stale";
        if (selecting) {
          const { rows: [selection] } = await db.query<HandleOwnership & {
            ready: boolean; unclaimed: boolean;
          }>(`
            SELECT EXISTS (SELECT FROM handle_reconciliation) AS ready,
              EXISTS (SELECT FROM historical_handle_collisions WHERE username = $1) AS collision,
              (SELECT account_id FROM legacy_identities WHERE protected_handle = $1) AS owner,
              count(i.account_id) > 0 AS linked, count(*) > count(i.account_id) AS unclaimed
            FROM historical_handle_names h LEFT JOIN legacy_identities i
              ON i.source = 'sp20' AND i.legacy_username = h.legacy_username
            WHERE h.folded = $1
          `, [fields.username]);
          if (!selection.ready) return "handlesClosed";
          if (needsHandleReview(selection)) return selection.unclaimed ? "unclaimedCollision" : "handleCollision";
          if (selection.owner && selection.owner !== accountId) return "handleInUse";
          if (selection.unclaimed && !selection.owner) return "historicalHandle";
        }
        await db.query(`
          UPDATE global_accounts SET username = $2, display_name = $3, signwriting_name = $4,
            preferred_locale = $5, preferred_sign_languages = $6,
            country = CASE WHEN $12 THEN $7 ELSE country END,
            region = CASE WHEN $12 THEN $8 ELSE region END,
            share_display_name = $9, share_sign_languages = $10, share_location = $11, profile_completed = true
          WHERE account_id = $1
        `, [accountId, fields.username, fields.display_name, fields.signwriting_name,
          fields.preferred_locale, fields.preferred_sign_languages, fields.country, fields.region,
          fields.share_display_name, fields.share_sign_languages, fields.share_location, updateLocation]);
      });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "23505" &&
          "constraint" in error && error.constraint === "global_accounts_username_unique") return "handleInUse";
      throw error;
    }
  }
}
