import { addDays, type Meal } from '@eats/shared';

export const MEAL_LABELS: Record<Meal, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  snack: 'Snacks',
};

/** "Today", "Yesterday", "Tomorrow", or a short date for anything further. */
export function humanDate(date: string, today: string): string {
  if (date === today) return 'Today';
  if (date === addDays(today, -1)) return 'Yesterday';
  if (date === addDays(today, 1)) return 'Tomorrow';
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

/** Format minutes since midnight in 12-hour AM/PM, e.g. 960 -> "4 PM" or "4:00 PM". */
export function formatMinutes12h(minute: number, compact = false): string {
  const wrapped = ((minute % (24 * 60)) + 24 * 60) % (24 * 60);
  const h24 = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  if (compact && m === 0) return `${h12} ${ampm}`;
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}

/** Format "HH:MM" (24-hour stored string) as 12-hour AM/PM, e.g. "16:00" -> "4 PM". */
export function formatTime12h(
  hhmm: string | null | undefined,
  compact = true,
): string | null {
  if (!hhmm) return null;
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return formatMinutes12h(h * 60 + m, compact);
}
