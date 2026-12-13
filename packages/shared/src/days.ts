/**
 * Calendar days. Days are local to America/Chicago (SPEC -> Data model and
 * rules), whatever zone the server or the phone happens to be in.
 */

/** The zone every day key is in. */
export const DAY_ZONE = 'America/Chicago';

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: DAY_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The Chicago calendar date of an instant, as YYYY-MM-DD. */
export function toDateKey(d: Date = new Date()): string {
  const parts = dayFormat.formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** A day key moved by whole days. Pure calendar arithmetic: no zone involved. */
export function addDays(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${p(dt.getUTCMonth() + 1)}-${p(dt.getUTCDate())}`;
}
