// Only resume a fresh GET. Never replay a submitted action or forward its query.
const tasks = new Set([
  "profile", "change-email", "connect-signpuddle", "recover-signpuddle",
  "admin/grants", "admin/legacy-claims", "admin/directory",
]);

export function loginTask(value: unknown) {
  return typeof value === "string" && tasks.has(value) ? value : "";
}

export function signInPath(base: string, path: string) {
  const task = loginTask(path.toLowerCase().slice(1).replace(/\/$/, ""));
  return base + "/login" + (task ? "?task=" + task : "");
}
