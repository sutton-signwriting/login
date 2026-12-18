import type { AccountSession } from "./accounts.js";
import type { Database } from "../database.js";
import { digest, newToken } from "./proofs.js";

type Entry = { username: string; selected: boolean; source: string; detail: string };
export type AssistanceDraft = { step: "choose" | "evidence" | "review"; entries: Entry[] };
type Form = Record<string, unknown>;

export async function readDraft(db: Database, holder: AccountSession, reference: string) {
  const { rows: [row] } = await db.query<{ draft: AssistanceDraft }>(`
    SELECT assistance_draft AS draft FROM account_sessions
    WHERE token_hash = $1 AND account_id = $2 AND assistance_draft->>'reference' = $3
  `, [digest(holder.token), holder.id, reference]);
  return row?.draft;
}

export async function replaceDraft(db: Database, holder: AccountSession, previous: string, next?: AssistanceDraft) {
  const reference = newToken();
  const result = await db.query(`
    UPDATE account_sessions SET assistance_draft = $4 WHERE token_hash = $1 AND account_id = $2
      AND ($3 = '' OR assistance_draft->>'reference' = $3)
  `, [digest(holder.token), holder.id, previous, next ? { ...next, reference } : null]);
  return result.rowCount ? reference : undefined;
}

function field(value: unknown, limit: number) {
  return typeof value === "string" && !value.includes("\0") && value.length <= limit ? value.trim() : "";
}

export function updateAssistance(draft: AssistanceDraft, form: Form) {
  const { action } = form;
  const { entries } = draft;
  if (draft.step === "choose" && action === "select") {
    // Leading and trailing spaces can distinguish historical usernames.
    const names = form.names ?? "";
    if (typeof names !== "string" || names.includes("\0") || names.length > 8000) return "selectionError";
    const checked = new Set([form.chosen].flat());
    for (const entry of entries) entry.selected = checked.has(entry.username);
    const added = names.split(/\r?\n/).filter(name => name.trim());
    if (new Set(added).size > 10) return "selectionError";
    for (const username of added) {
      const existing = entries.find(entry => entry.username === username);
      if (existing) existing.selected = true;
      else entries.push({ username, selected: true, source: "", detail: "" });
    }
    const count = entries.filter(entry => entry.selected).length;
    if (!count || count > 10) return "selectionError";
    draft.step = "evidence";
  } else if (draft.step === "evidence" && (action === "review" || action === "back")) {
    for (const [index, entry] of entries.entries()) {
      if (!entry.selected) continue;
      entry.source = field(form["source" + index], 300);
      entry.detail = field(form["detail" + index], 1000);
    }
    if (action === "back") draft.step = "choose";
    else if (entries.some(entry => entry.selected && (!entry.source || Array.from(entry.detail).length < 20))) {
      return "evidenceError";
    } else draft.step = "review";
  } else if (draft.step === "review" && (action === "edit" || action === "back")) {
    draft.step = action === "edit" ? "evidence" : "choose";
  } else return "invalidRequest";
}
