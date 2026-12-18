import { assistanceNames } from "../assistance-names.js";
import type { AccountSession } from "./accounts.js";
import type { Database } from "../database.js";
import { digest, newToken } from "./proofs.js";

type Entry = { username: string; selected: boolean; source: string; detail: string };
export type AssistanceDraft = { step: "choose" | "evidence" | "review"; entries: Entry[]; typed?: string };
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
  if (typeof value !== "string" || value.includes("\0")) return "";
  const normalized = value.replaceAll("\r\n", "\n");
  return normalized.length <= limit ? normalized : "";
}

export function updateAssistance(draft: AssistanceDraft, form: Form): "selectionError" | "evidenceError" | "invalidRequest" | "assistanceUnavailable" | undefined {
  const { action } = form;
  const { entries } = draft;
  if (draft.step === "choose" && action === "select") {
    const typed = field(form.names, 8000);
    const checked = [form.chosen].flat().filter((value): value is string => typeof value === "string");
    const available = new Set(entries.map(entry => entry.username));
    const selected = assistanceNames(checked.filter(name => available.has(name)), typed);
    if (!selected.size || selected.size > 10 || (form.names && !typed)) {
      draft.typed = typed;
      for (const entry of entries) entry.selected = checked.includes(entry.username);
      return "selectionError";
    }
    delete draft.typed;
    for (const entry of entries) entry.selected = selected.has(entry.username);
    for (const username of selected) {
      if (!available.has(username)) entries.push({ username, selected: true, source: "", detail: "" });
    }
    draft.step = "evidence";
  } else if (draft.step === "evidence" && (action === "review" || action === "back")) {
    for (const [index, entry] of entries.entries()) {
      if (!entry.selected) continue;
      entry.source = field(form["source" + index], 300).trim();
      entry.detail = field(form["detail" + index], 1000).trim();
    }
    if (action === "back") draft.step = "choose";
    else if (entries.some(entry => entry.selected && (!entry.source || Array.from(entry.detail).length < 20))) {
      return "evidenceError";
    } else draft.step = "review";
  } else if (draft.step === "review" && (action === "edit" || action === "back")) {
    draft.step = action === "edit" ? "evidence" : "choose";
  } else return "invalidRequest";
}
