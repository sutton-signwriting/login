import { fileURLToPath } from "node:url";
import { parseCookie } from "cookie";
import express, { type Express, type Request, type Response } from "express";
import type { Pool, PoolClient } from "pg";
import type { PartnerSessions } from "../../src/partner/sessions.js";

export type EntryRequest = { purpose: "save"; id: string; sessionId: string; expires: number; path: string; channel?: string };

// Only the partner reconstructs a reader URL. Never accept an arbitrary return destination.
function readingPlace(req: Request) {
  const params = new URLSearchParams();
  for (const key of ["lang", "search", "filter", "layout", "position"]) {
    const value = req.query[key];
    if (typeof value === "string" && /^[a-zA-Z0-9-]{1,32}$/.test(value)) params.set(key, value);
  }
  const query = params.size ? "?" + params : "";
  const position = params.get("position");
  const anchor = position ? "#example-" + position : "";
  const path = "/reader/" + req.params.id + query + anchor;
  return { params, query, path, position };
}

const validEntry = /^[1-9][0-9]{0,15}$/;

function localBookmarks(req: Request) {
  const cookie = parseCookie(req.headers.cookie ?? "")["__Host-bookmarks"] ?? "";
  return new Set(cookie.split(",").filter(id => validEntry.test(id)));
}

export async function partnerReader(app: Express, pool: Pool, sessions: PartnerSessions,
  origin: string, sessionId: (req: Request) => string, now: () => number,
  authorize: (req: Request, res: Response, entry: EntryRequest) => Promise<void>) {
  await pool.query(`
    CREATE TABLE reader_actions (
      session_id text PRIMARY KEY REFERENCES partner_sessions ON DELETE CASCADE,
      entry text NOT NULL, expires bigint NOT NULL, confirmation uuid DEFAULT gen_random_uuid()
    );
    CREATE TABLE account_saves (account text NOT NULL, entry text NOT NULL);
  `);
  const deadline = () => now() + 5 * 60_000;

  async function readAction(db: Pool | PoolClient, session: string, entry: string) {
    const { rows: [action] } = await db.query<{ confirmation: string; expires: string }>(
      "SELECT confirmation, expires FROM reader_actions WHERE session_id = $1 AND entry = $2", [session, entry]);
    return action && { confirmation: action.confirmation, expired: now() >= Number(action.expires) };
  }

  app.get("/entry-window.js", (_req, res) => res.sendFile(fileURLToPath(new URL("./entry-window.js", import.meta.url))));
  app.use("/reader/:id", (req, res, next) => {
    if (!validEntry.test(req.params.id)) return res.sendStatus(404);
    next();
  });
  app.get("/reader/:id", async (req, res) => {
    const { id } = req.params;
    const { params, query, position } = readingPlace(req);
    const bookmarks = localBookmarks(req);
    const session = await sessions.use(sessionId(req), "user");
    const action = session && await readAction(pool, sessionId(req), id);
    const saves = session && await pool.query("SELECT 1 FROM account_saves WHERE account = $1 AND entry = $2",
      [session.account, id]);
    const examples = Array.from({ length: 10 }, (_, i) =>
      `<p class="example" id="example-${i + 1}">Example ${i + 1}</p>`);
    const split = Number(position) || 0;
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "same-origin" }).send(`<style>
      dialog::backdrop { background: #17123d99; backdrop-filter: blur(4px) }
      dialog { margin-bottom: 12px; border: none; border-radius: 12px }
      main { padding: 3rem; font: 20px system-ui; color: #211e42 }
      article { padding-bottom: 100vh }
      article .example { height: ${params.get("layout") === "compact" ? 120 : 240}px; margin: 0 }
    </style><main><h1>Entry ${id}</h1><p>River</p>
      <p>Search: ${params.get("search") ?? ""} · Filter: ${params.get("filter") ?? "all"} · Layout: ${params.get("layout") ?? "full"}</p>
      <p>Local bookmarks: ${[...bookmarks].join(", ")}</p>
      <article>${examples.slice(0, split).join("")}
      ${bookmarks.has(id) ? "" : `<form method="post" action="/reader/${id}/bookmark${query}">
        <button>Bookmark locally</button></form>`}
      ${session ? `<p>Account saves: ${saves?.rowCount}</p>` : ""}
      ${action ? `<form method="post" action="/reader/${id}/${action.expired ? "restart" : "save"}${query}">
        ${action.expired ? "<p>Action expired. Nothing was saved.</p>" : ""}
        <button name="confirmation" value="${action.confirmation}">${action.expired ? "Start again" : "Save to account"}</button></form>` : ""}
      <a href="/reader/${id}/start${query}" ${session ? "hidden" : ""}>Sign in to save</a>
      ${examples.slice(split).join("")}</article></main>
      <dialog><form method="dialog">Continue in Login · <a href="/reader/${id}/start${query}">Use this tab</a>
        <button>Keep reading</button></form></dialog>
      <script type="module" src="/entry-window.js"></script>`);
  });
  app.get("/reader/:id/start", (req, res) => {
    const channel = req.query.window;
    if (channel !== undefined && (typeof channel !== "string" || !/^[a-f0-9-]{36}$/.test(channel))) return res.sendStatus(400);
    return authorize(req, res,
      { purpose: "save", id: req.params.id, sessionId: sessionId(req), expires: deadline(), path: readingPlace(req).path, channel });
  });
  app.post("/reader/:id/:choice", express.urlencoded({ extended: false }), async (req, res) => {
    if (req.get("origin") !== origin) return res.sendStatus(403);
    const { id: entry, choice } = req.params;
    if (choice === "bookmark") {
      const bookmarks = localBookmarks(req).add(entry);
      res.cookie("__Host-bookmarks", [...bookmarks].join(","), { secure: true, sameSite: "lax", httpOnly: true, path: "/" });
      return res.redirect(303, readingPlace(req).path);
    }
    const id = sessionId(req);
    const accepted = await sessions.withLiveSession(id, async (db, session) => {
      const action = await readAction(db, id, entry);
      if (!action || action.confirmation !== req.body?.confirmation) return false;
      if (choice === "restart" && action.expired) {
        await db.query("UPDATE reader_actions SET confirmation = gen_random_uuid(), expires = $2 WHERE session_id = $1",
          [id, deadline()]);
      } else if (choice === "save") {
        if (action.expired) return true; // Redisplay the expired action without saving.
        await db.query("INSERT INTO account_saves VALUES ($1, $2)", [session.account, entry]);
        await db.query("DELETE FROM reader_actions WHERE session_id = $1", [id]);
      } else return false;
      return true;
    });
    if (!accepted) return res.sendStatus(403);
    res.redirect(303, readingPlace(req).path);
  });

  return async function returnToEntry(res: Response, entry: EntryRequest, session?: string) {
    if (session) await pool.query("INSERT INTO reader_actions (session_id, entry, expires) VALUES ($1, $2, $3)",
      [session, entry.id, entry.expires]);
    const { path } = entry;
    if (!entry.channel) return res.redirect(303, path);
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).send(
      `<a href="${path}">Return to Entry</a><script>
        new BroadcastChannel("${entry.channel}").postMessage("finished");
        window.close();
      </script>`);
  };
}
