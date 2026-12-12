export function textField(value: unknown) {
  if (value === undefined) return "";
  if (typeof value === "string" && !value.includes("\0")) return value.trim();
}

export function exceedsLimit(value: string, limit: number) {
  return Array.from(value).length > limit;
}
