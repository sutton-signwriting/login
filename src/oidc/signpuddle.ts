// Only the registered site and a constrained action/number pair may affect the ribbon.
export function entryContext(site: unknown, value: unknown) {
  if (site !== "test.signpuddle.org" && site !== "www.signpuddle.org" && site !== "signpuddle.org") return;
  if (typeof value !== "string") return;
  const match = /^(save|read):([1-9][0-9]{0,15})$/.exec(value);
  if (match) return { save: match[1] === "save", number: match[2] };
}
