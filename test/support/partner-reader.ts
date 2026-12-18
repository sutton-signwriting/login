import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseCookie } from "cookie";
import express, { type Request, type Response } from "express";
import type { PartnerSession } from "../../src/partner/sessions.js";
import type { PartnerContext } from "./oidc-partner.js";

type ReaderAction = { id: string; expires: number; confirmation: string };
export type EntryRequest = { purpose: "save"; action: ReaderAction; sessionId: string; path: string; channel?: string };

// Only the partner reconstructs a reader URL. Never accept an arbitrary return destination.
function readingPlace(req: Request) {
  const params = new URLSearchParams();
  for (const key of ["lang", "search", "filter", "layout", "position"]) {
    const input = req.query[key];
    for (const value of Array.isArray(input) ? input : [input]) {
      if (typeof value === "string") params.append(key, value);
    }
  }
  const query = params.size ? "?" + params : "";
  const position = Number(params.get("position"));
  const anchor = Number.isInteger(position) && position >= 1 && position <= 10 ? "#example-" + position : "";
  const path = "/reader/" + req.params.id + query + anchor;
  return { params, query: query.replaceAll("&", "&amp;"), path, position: anchor ? position : 0 };
}

function text(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

const validEntry = /^[1-9][0-9]{0,15}$/;

function localBookmarks(req: Request) {
  const cookie = parseCookie(req.headers.cookie ?? "")["__Host-bookmarks"] ?? "";
  return new Set(cookie.split(",").filter(id => validEntry.test(id)));
}

export async function partnerReader({ app, pool, sessions, origin, sessionId }: PartnerContext, now: () => number,
  authorize: (req: Request, res: Response, entry: EntryRequest) => Promise<void>) {
  await pool.query("CREATE TABLE account_saves (account text NOT NULL, entry text NOT NULL)");

  function newAction(id: string): ReaderAction {
    return { id, expires: now() + 5 * 60_000, confirmation: randomUUID() };
  }

  function readAction(session: PartnerSession & { readerAction?: ReaderAction }, entry: string) {
    const action = session.readerAction;
    if (action?.id === entry) return { confirmation: action.confirmation, expired: now() >= action.expires };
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
    const action = session && readAction(session, id);
    const saves = session && await pool.query("SELECT 1 FROM account_saves WHERE account = $1 AND entry = $2",
      [session.account, id]);
    const examples = Array.from({ length: 10 }, (_, i) =>
      `<p class="example" id="example-${i + 1}">Example ${i + 1}</p>`);
    const search = text(params.get("search") ?? "");
    const filters = text(params.getAll("filter").join(", ") || "all");
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "same-origin" }).send(`<style>
      dialog::backdrop { background: #17123d99; backdrop-filter: blur(4px) }
      dialog { margin-bottom: 12px; border: none; border-radius: 12px }
      main { padding: 3rem; font: 20px system-ui; color: #211e42 }
      article { padding-bottom: 100vh }
      article .example { height: ${params.get("layout") === "compact" ? 120 : 240}px; margin: 0 }
    </style><main><h1>Entry ${id}</h1><p>River</p>
      <p>Search: ${search} · Filters: ${filters} · Layout: ${text(params.get("layout") ?? "full")}</p>
      <p>Local bookmarks: ${[...bookmarks].join(", ")}</p>
      <article>${examples.slice(0, position).join("")}
      ${bookmarks.has(id) ? "" : `<form method="post" action="/reader/${id}/bookmark${query}">
        <button>Bookmark locally</button></form>`}
      ${session ? `<p>Account saves: ${saves?.rowCount}</p>` : ""}
      ${action ? `<form method="post" action="/reader/${id}/${action.expired ? "restart" : "save"}${query}">
        ${action.expired ? "<p>Action expired. Nothing was saved.</p>" : ""}
        <button name="confirmation" value="${action.confirmation}">${action.expired ? "Start again" : "Save to account"}</button></form>` : ""}
      <a href="/reader/${id}/start${query}" ${session ? "hidden" : ""}>Sign in to save</a>
      ${examples.slice(position).join("")}</article></main>
      <dialog><form method="dialog">Continue in Login · <a href="/reader/${id}/start${query}">Use this tab</a>
        <button>Keep reading</button></form></dialog>
      <script type="module" src="/entry-window.js"></script>`);
  });
  app.get("/reader/:id/start", (req, res) => {
    const channel = req.query.window;
    if (channel !== undefined && (typeof channel !== "string" || !/^[a-f0-9-]{36}$/.test(channel))) return res.sendStatus(400);
    return authorize(req, res,
      { purpose: "save", action: newAction(req.params.id), sessionId: sessionId(req), path: readingPlace(req).path, channel });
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
      const action = readAction(session, entry);
      if (!action || action.confirmation !== req.body?.confirmation) return false;
      if (choice === "restart" && action.expired) {
        await db.query("UPDATE partner_sessions SET state = jsonb_set(state, '{readerAction}', $2) WHERE id = $1",
          [id, newAction(entry)]);
      } else if (choice === "save") {
        if (action.expired) return true; // Redisplay the expired action without saving.
        await db.query("INSERT INTO account_saves VALUES ($1, $2)", [session.account, entry]);
        await db.query("UPDATE partner_sessions SET state = state - 'readerAction' WHERE id = $1", [id]);
      } else return false;
      return true;
    });
    if (!accepted) return res.sendStatus(403);
    res.redirect(303, readingPlace(req).path);
  });

  return function returnToEntry(res: Response, entry: EntryRequest) {
    const { path } = entry;
    if (!entry.channel) return res.redirect(303, path);
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).send(
      `<a href="${text(path)}">Return to Entry</a><script>
        new BroadcastChannel("${entry.channel}").postMessage("finished");
        window.close();
      </script>`);
  };
}
