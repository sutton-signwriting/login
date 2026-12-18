import type { Pool } from "pg";
import { lockLegacyMembership } from "./legacy-claims.js";
import { inTransaction, type Database } from "../database.js";

export const handlePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{2,31}$/;
export const reservedHandles = new Set([
  "admin", "login", "logout", "api", "oauth", "oidc", "account", "directory", "map", "support", "healthz",
]);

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
  constructor(private readonly pool: Pool) {}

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

  async skip(accountId: string) {
    await this.pool.query("UPDATE global_accounts SET profile_completed = true WHERE account_id = $1", [accountId]);
  }

  async save(accountId: string, fields: ProfileFields, updateLocation: boolean) {
    try {
      return await inTransaction(this.pool, async db => {
        if (fields.username) {
          const { rows: [current] } = await db.query("SELECT username FROM global_accounts WHERE account_id = $1 FOR UPDATE", [accountId]);
          if (fields.username !== current.username) {
            await lockLegacyMembership(db);
            const { rows: [selection] } = await db.query(`
              SELECT EXISTS (SELECT FROM handle_reconciliation) AS ready,
                EXISTS (SELECT FROM historical_handle_names WHERE folded = $1) AS reserved
            `, [fields.username]);
            if (!selection.ready) return "handlesClosed";
            if (selection.reserved) return "historicalHandle";
          }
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
