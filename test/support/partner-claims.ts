import { createHmac } from "node:crypto";
import express from "express";
import type { Pool } from "pg";
import type { Configuration } from "openid-client";
import { createIssuerTokenVerifier } from "../../src/partner/issuer-token.js";

function uuid(value: unknown) {
  return typeof value === "string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
}

export function partnerClaims(app: express.Express, origin: string, pool: Pool) {
  const audience = origin + "/account-claims";
  const requests: string[] = [];
  const delivery = { offline: false, receipt: undefined as string | undefined };
  let pairing: { verify: ReturnType<typeof createIssuerTokenVerifier>; clientId: string; secret: string } | undefined;
  app.post("/account-claims", express.text({ type: "application/jwt", limit: "16kb" }), async (req, res) => {
    if (!pairing || typeof req.body !== "string") return res.sendStatus(400);
    const { verify, clientId, secret } = pairing;
    const token = req.body;
    const override = delivery.receipt;
    requests.push(token);
    if (delivery.offline) return res.sendStatus(503);
    const proof = await verify(token);
    if (!proof || proof.aud !== audience || proof.client_id !== clientId || !uuid(proof.sub) ||
        !uuid(proof.claim_id) || proof.source !== "sp20" || typeof proof.legacy_username !== "string" ||
        !proof.legacy_username || /[\0\uD800-\uDFFF]/u.test(proof.legacy_username) ||
        !Number.isSafeInteger(proof.iat) || proof.exp !== proof.iat! + 60) return res.sendStatus(400);
    const identity = [proof.iss, proof.claim_id, proof.sub, proof.source, proof.legacy_username];
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("LOCK TABLE received_claims IN SHARE ROW EXCLUSIVE MODE");
      const inserted = await db.query(`INSERT INTO received_claims (issuer, claim_id, subject, source, legacy_username)
        VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`, identity);
      if (inserted.rowCount) {
        // Only collections covered by the new name qualify. Rank all claimed names there.
        await db.query(`INSERT INTO restored_permissions (issuer, subject, collection, level)
          SELECT issuer, subject, collection, max(level)
          FROM received_claims JOIN historical_permissions USING (legacy_username)
          WHERE issuer = $1 AND subject = $2 AND collection IN (
            SELECT collection FROM historical_permissions WHERE legacy_username = $3
          ) GROUP BY issuer, subject, collection
          ON CONFLICT (issuer, subject, collection) DO UPDATE
          SET level = EXCLUDED.level, changes = restored_permissions.changes + 1`,
        [proof.iss, proof.sub, proof.legacy_username]);
      } else {
        const repeat = await db.query(`SELECT FROM received_claims WHERE issuer = $1 AND claim_id = $2
          AND subject = $3 AND source = $4 AND legacy_username = $5`, identity);
        if (!repeat.rowCount) {
          await db.query("ROLLBACK");
          return res.sendStatus(409);
        }
      }
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
    const receipt = createHmac("sha256", secret).update("account-claim-accepted:" + token).digest("base64url");
    res.set("SignPuddle-Claim-Receipt", override ?? receipt).sendStatus(204);
  });
  return { requests, delivery, async pair(config: Configuration) {
    await pool.query(`CREATE TABLE received_claims (
      issuer text NOT NULL, claim_id uuid NOT NULL, subject uuid NOT NULL, source text NOT NULL,
      legacy_username text COLLATE "C" NOT NULL,
      PRIMARY KEY (issuer, claim_id), UNIQUE (issuer, source, legacy_username)
    );
    CREATE TABLE historical_permissions (
      legacy_username text COLLATE "C", collection text, level int NOT NULL,
      PRIMARY KEY (legacy_username, collection)
    );
    CREATE TABLE restored_permissions (
      issuer text, subject uuid, collection text, level int NOT NULL, changes int NOT NULL DEFAULT 1,
      PRIMARY KEY (issuer, subject, collection)
    )`);
    const { client_id, client_secret } = config.clientMetadata();
    const verify = createIssuerTokenVerifier(config, {
      audience, typ: "account-claim+jwt", maxTokenAge: 60, requiredClaims: ["exp", "iat", "sub"],
    });
    pairing = { verify, clientId: client_id, secret: client_secret! };
  } };
}
