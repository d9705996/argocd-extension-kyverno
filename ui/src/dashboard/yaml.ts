// Minimal JSON -> YAML for displaying policy definitions (read only).

const pad = (n: number) => '  '.repeat(n);

const NEEDS_QUOTES = /^\s|\s$|^[-?:,[\]{}#&*!|>'"%@`]|: | #|^(true|false|null|yes|no|on|off|~)$|^[+-]?[0-9.]+$/i;

function scalar(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const s = String(v);
  return s === '' || NEEDS_QUOTES.test(s) ? JSON.stringify(s) : s;
}

const isComplex = (v: unknown) =>
  (Array.isArray(v) && v.length > 0) || (v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length > 0);

function value(key: string, v: unknown, level: number): string[] {
  const p = pad(level);
  if (typeof v === 'string' && v.includes('\n')) {
    return [`${p}${key}: |-`, ...v.split('\n').map((l) => pad(level + 1) + l)];
  }
  if (!isComplex(v)) {
    const empty = Array.isArray(v) ? '[]' : v !== null && typeof v === 'object' ? '{}' : scalar(v);
    return [`${p}${key}: ${empty}`];
  }
  return [`${p}${key}:`, ...render(v, Array.isArray(v) ? level : level + 1)];
}

function render(v: unknown, level: number): string[] {
  if (Array.isArray(v)) {
    const out: string[] = [];
    for (const item of v) {
      if (isComplex(item) && !Array.isArray(item)) {
        const lines = render(item, level + 1);
        lines[0] = pad(level) + '- ' + lines[0].slice(pad(level + 1).length);
        out.push(...lines);
      } else if (typeof item === 'string' && item.includes('\n')) {
        out.push(`${pad(level)}- |-`, ...item.split('\n').map((l) => pad(level + 1) + l));
      } else {
        out.push(`${pad(level)}- ${isComplex(item) ? JSON.stringify(item) : scalar(item)}`);
      }
    }
    return out;
  }
  if (v !== null && typeof v === 'object') {
    return Object.entries(v as Record<string, unknown>).flatMap(([k, val]) => value(k, val, level));
  }
  return [pad(level) + scalar(v)];
}

export function toYAML(v: unknown): string {
  return render(v, 0).join('\n');
}
