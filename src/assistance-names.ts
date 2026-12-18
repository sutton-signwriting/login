// Leading and trailing spaces can distinguish historical usernames.
export function assistanceNames(checked: string[], typed: string) {
  return new Set([...checked, ...typed.split(/\r?\n/).filter(name => name.trim())]);
}
