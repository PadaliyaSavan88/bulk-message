const TOKEN = /\{([^{}\n]+)\}/g;
const key = (s: string) => s.trim().toLowerCase();

/** Columns named in the text, in first-use order, plus any that don't exist. */
export function findTokens(text: string, columns: string[]) {
  const byKey = new Map(columns.map((c) => [key(c), c]));
  const used = new Set<string>();
  const unknown = new Set<string>();
  for (const [, raw] of text.matchAll(TOKEN)) {
    const column = byKey.get(key(raw));
    if (column) used.add(column);
    else unknown.add(raw.trim());
  }
  return { used: [...used], unknown: [...unknown] };
}

export function render(text: string, values: Record<string, string>, fallbacks: Record<string, string>) {
  const byKey = new Map(Object.keys(values).map((c) => [key(c), c]));
  return text.replace(TOKEN, (whole, raw: string) => {
    const column = byKey.get(key(raw));
    if (column === undefined) return whole;
    return values[column].trim() || (fallbacks[column] ?? '').trim();
  });
}
