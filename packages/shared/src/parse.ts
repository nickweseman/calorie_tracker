/**
 * Strict numeric parsing for food quantities, servings, macros, and goals
 * (Phase 13 WS8).
 *
 * Accepts:
 *  - Plain numbers: "120", "12.5", ".5", "0"
 *  - Thousands-separated numbers: "1,000", "2,415.5"
 *  - Simple fractions: "1/2", "3/4", "1/3"
 *  - Mixed numbers: "1 1/2", "2 3/4"
 *
 * Rejects trailing junk or malformed strings ("1/2abc", "1,2", "12..3", "1/0")
 * by returning NaN so `1/2` never logs as `1` and `1,000` never logs as `1.0`.
 */
export function parseStrictNumber(raw: string | number | null | undefined): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : Number.NaN;
  if (raw === null || raw === undefined) return Number.NaN;
  const s = raw.trim();
  if (!s) return Number.NaN;

  // Mixed number: "1 1/2" or "-1 1/2"
  const mixed = /^([+-]?\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(s);
  if (mixed) {
    const whole = Number(mixed[1]);
    const num = Number(mixed[2]);
    const den = Number(mixed[3]);
    if (den === 0) return Number.NaN;
    const sign = whole < 0 || s.startsWith('-') ? -1 : 1;
    return sign * (Math.abs(whole) + num / den);
  }

  // Simple fraction: "1/2" or "3/4"
  const frac = /^([+-]?\d+)\s*\/\s*(\d+)$/.exec(s);
  if (frac) {
    const num = Number(frac[1]);
    const den = Number(frac[2]);
    if (den === 0) return Number.NaN;
    return num / den;
  }

  // Thousands-separated number: "1,000" or "12,345.67"
  if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s)) {
    return Number(s.replace(/,/g, ''));
  }

  // Standard decimal: "120", "12.5", ".5", "-3.2"
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s)) {
    return Number(s);
  }

  return Number.NaN;
}

/** True when `raw` is non-empty and parses cleanly via `parseStrictNumber`. */
export function isValidStrictNumber(raw: string): boolean {
  return Number.isFinite(parseStrictNumber(raw));
}
