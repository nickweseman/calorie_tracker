import type { DayResponse } from '@eats/shared';
import type { QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { api } from './api.ts';
import { keys } from './queries.ts';

/** How long a removed entry can still be brought back. */
export const UNDO_MS = 5000;

interface Pending {
  id: string;
  food: string;
  date: string;
  timer: ReturnType<typeof setTimeout>;
  /** The delete has been sent; too late to undo. */
  sent: boolean;
}

/**
 * Entries removed from the log but not yet deleted on the server.
 *
 * Removing hides the entry at once and deletes it only after UNDO_MS, so Undo
 * just cancels the timer. Nothing has to be recreated, which matters for a
 * one-off dish: the server drops the dish itself with its last entry.
 * Leaving the app sends the delete straight away instead of losing it.
 */
let pending: Pending[] = [];
let client: QueryClient | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  pending = [...pending];
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

async function commit(p: Pending) {
  if (p.sent) return;
  clearTimeout(p.timer);
  p.sent = true;
  emit();
  try {
    await api.deleteEntry(p.id);
    // Kept hidden until the refetched day no longer has it, so it doesn't
    // flash back in between.
    await client?.invalidateQueries({ queryKey: keys.day(p.date) });
    void client?.invalidateQueries({ queryKey: ['recent'] });
  } finally {
    pending = pending.filter((q) => q !== p);
    emit();
  }
}

export function removeEntry(
  qc: QueryClient,
  entry: { id: string; food: { name: string } },
  date: string,
) {
  client = qc;
  if (pending.some((p) => p.id === entry.id)) return;
  const p: Pending = {
    id: entry.id,
    food: entry.food.name,
    date,
    sent: false,
    timer: setTimeout(() => void commit(p), UNDO_MS),
  };
  pending.push(p);
  emit();
}

/** Bring back everything still waiting. */
export function undoRemovals() {
  for (const p of pending) if (!p.sent) clearTimeout(p.timer);
  pending = pending.filter((p) => p.sent);
  emit();
}

export function commitRemovals() {
  for (const p of pending) void commit(p);
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') commitRemovals();
  });
}

/** The ones still waiting, newest last. */
export function useUndoable() {
  return useSyncExternalStore(subscribe, () => pending).filter((p) => !p.sent);
}

/** Ids hidden on a day, as one string so the snapshot stays stable. */
export function useHiddenOn(date: string): string {
  return useSyncExternalStore(subscribe, () =>
    pending
      .filter((p) => p.date === date)
      .map((p) => p.id)
      .join(','),
  );
}

/** The day without the given entries, totals summed again. */
export function without(day: DayResponse, ids: string): DayResponse {
  const hide = new Set(ids.split(','));
  const meals = Object.fromEntries(
    Object.entries(day.meals).map(([m, list]) => [
      m,
      (list ?? []).filter((e) => !hide.has(e.id)),
    ]),
  ) as DayResponse['meals'];
  const all = Object.values(meals).flatMap((l) => l ?? []);
  const sum = (k: 'proteinG' | 'carbsG' | 'fatG') =>
    Math.round(all.reduce((a, e) => a + e[k], 0) * 10) / 10;
  return {
    ...day,
    meals,
    totals: {
      kcal: Math.round(all.reduce((a, e) => a + e.kcal, 0)),
      proteinG: sum('proteinG'),
      carbsG: sum('carbsG'),
      fatG: sum('fatG'),
    },
  };
}
