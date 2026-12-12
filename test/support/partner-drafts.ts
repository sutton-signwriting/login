import express, { type Express, type Request } from "express";
import type { Pool } from "pg";
import type { PartnerSessions } from "../../src/partner/sessions.js";

export async function partnerDrafts(app: Express, pool: Pool, sessions: PartnerSessions,
  origin: string, sessionId: (req: Request) => string) {
  await pool.query(`
    CREATE TABLE draft_collections (
      id text PRIMARY KEY,
      country text NOT NULL,
      region text NOT NULL,
      body text NOT NULL DEFAULT ''
    );
    INSERT INTO draft_collections (id, country, region) VALUES ('writing', 'US', 'US-CA');
    CREATE TABLE collection_edit_grants (
      collection_id text NOT NULL REFERENCES draft_collections,
      issuer text NOT NULL,
      subject text NOT NULL,
      PRIMARY KEY (collection_id, issuer, subject)
    );
    CREATE TABLE writer_drafts (
      collection_id text NOT NULL REFERENCES draft_collections,
      issuer text NOT NULL,
      subject text NOT NULL,
      body text NOT NULL,
      PRIMARY KEY (collection_id, issuer, subject)
    );
  `);

  const path = "/collections/:id/draft";
  app.get(path, async (req, res) => {
    const session = await sessions.use(sessionId(req), "user");
    res.set("Cache-Control", "no-store");
    if (!session) return res.sendStatus(401);
    const { rows: [draft] } = await pool.query<{ body: string }>(`
      SELECT body FROM writer_drafts WHERE collection_id = $1 AND issuer = $2 AND subject = $3
    `, [req.params.id, session.issuer, session.sub]);
    return draft ? res.json(draft) : res.sendStatus(404);
  });

  app.put(path, express.json({ limit: "16kb" }), async (req, res) => {
    if (req.get("origin") !== origin) return res.sendStatus(403);
    const session = await sessions.use(sessionId(req), "user");
    if (!session) return res.sendStatus(401);
    const body: unknown = req.body?.body;
    if (typeof body !== "string" || body.includes("\u0000")) return res.sendStatus(400);
    const result = await pool.query(`
      INSERT INTO writer_drafts (collection_id, issuer, subject, body)
        SELECT id, $2, $3, $4 FROM draft_collections WHERE id = $1
      ON CONFLICT (collection_id, issuer, subject) DO UPDATE SET body = excluded.body
    `, [req.params.id, session.issuer, session.sub, body]);
    return res.sendStatus(result.rowCount ? 204 : 404);
  });

  app.get("/collections/:id/content", async (req, res) => {
    const session = await sessions.use(sessionId(req), "user");
    res.set("Cache-Control", "no-store");
    if (!session) return res.sendStatus(401);
    const { rows: [collection] } = await pool.query<{ body: string }>(`
      SELECT collection.body FROM draft_collections AS collection
      JOIN collection_edit_grants AS permission ON permission.collection_id = collection.id
      WHERE collection.id = $1 AND permission.issuer = $2 AND permission.subject = $3
    `, [req.params.id, session.issuer, session.sub]);
    return collection ? res.json(collection) : res.sendStatus(403);
  });

  app.post(path + "/save", async (req, res) => {
    if (req.get("origin") !== origin) return res.sendStatus(403);
    const id = sessionId(req);
    const { rows: [collection] } = await pool.query<{ country: string; region: string }>(
      "SELECT country, region FROM draft_collections WHERE id = $1", [req.params.id]);
    if (!collection) return res.sendStatus(404);
    const authority = await sessions.authorizeSiteWrite(id, "edit", { scope: "region", ...collection }, false);
    if (authority.decision === "sign-in") return res.sendStatus(401);
    if (authority.decision !== "allow") return res.sendStatus(403);

    // Check the local grant and session in the same statement that moves the draft into the collection.
    const result = await pool.query(`
      WITH saved AS (
        DELETE FROM writer_drafts AS draft WHERE collection_id = $1 AND EXISTS (
          SELECT 1 FROM collection_edit_grants AS permission JOIN partner_sessions AS session
            ON session.state->>'issuer' = permission.issuer AND session.state->>'sub' = permission.subject
          WHERE session.id = $2 AND NOT session.closing AND permission.collection_id = draft.collection_id
            AND permission.issuer = draft.issuer AND permission.subject = draft.subject
          FOR UPDATE OF session FOR KEY SHARE OF permission
        )
        RETURNING draft.body
      )
      UPDATE draft_collections SET body = saved.body FROM saved WHERE id = $1
    `, [req.params.id, id]);
    return res.sendStatus(result.rowCount ? 204 : 403);
  });
}
