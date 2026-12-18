import { uuid } from "./form-protection.js";

// Only resume a fresh GET. Never replay a submitted action or forward its query.
const tasks = new Set([
  "sessions", "profile", "change-password", "change-email", "connect-signpuddle", "recover-signpuddle", "assist-signpuddle",
  "directory/submit", "directory/submissions",
]);

export function loginTask(value: unknown) {
  if (typeof value !== "string") return "";
  if (tasks.has(value)) return value;
  const submission = /^directory\/submissions\/([^/]+)(?:\/edit)?$/.exec(value);
  return submission && uuid(submission[1]) ? value : "";
}

export function signInPath(base: string, path: string) {
  const task = loginTask(path.toLowerCase().slice(1).replace(/\/$/, ""));
  return base + "/login" + (task ? "?task=" + task : "");
}
