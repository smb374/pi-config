// Minimal dotenv parser: no variable expansion, no command execution.
const LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;
const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", '"': '"', "\\": "\\" };

const DOUBLE_QUOTED = /^"(?:\\.|[^"\\])*"$/;

function parseValue(raw: string): string | undefined {
  const v = raw.trim();
  const quote = v[0];
  if (quote !== "'" && quote !== '"') return v;
  if (quote === "'") return v.length >= 2 && v.endsWith(quote) ? v.slice(1, -1) : undefined;
  if (!DOUBLE_QUOTED.test(v)) return undefined;
  return v.slice(1, -1).replace(/\\(.)/g, (m, c: string) => ESCAPES[c] ?? m);
}

export function parse(text: string): Record<string, string> {
  // Null prototype so a "__proto__" key is stored as data.
  const out: Record<string, string> = Object.create(null);
  for (const line of text.split(/\r?\n/)) {
    const match = LINE.exec(line.trim());
    if (match?.[1] === undefined || match[2] === undefined) continue;
    const value = parseValue(match[2]);
    if (value !== undefined) out[match[1]] = value;
  }
  return out;
}
