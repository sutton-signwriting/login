import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";

export function readPrivateJson(path: string): unknown {
  const fd = openSync(path, "r");
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600) throw Error("Expected a mode-600 JSON file.");
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
}
