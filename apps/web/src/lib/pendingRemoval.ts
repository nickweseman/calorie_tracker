import {
  goalRemaining,
  missingNutrients,
  sumNutrients,
  type DayResponse,
  type LogEntryResponse,
} from '@eats/shared';
import type { QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { api } from './api.ts';
import { keys } from './queries.ts';
import { showToast } from './toastStore.ts';

/** How long a removed entry can still be brought back. */
export const UNDO_MS = 5000;

interface Pending {
  id: string;
  food: string;
  date: string;
  fromDefault: boolean;
  slotId: string;
  defaultItemId: string | null;
  timer: ReturnType<typeof setTimeout>;
  /** The delete has been sent; too late to undo. */
  sent: boolean;
  /** The delete failed on the server; keep hidden while user retries. */
  failed: boolean;
}

/**
 * Entries removed from the log but not yet deleted on the server.
 *
 * Removing hides the entry at once and deletes it only after UNDO_MS, so Undo
 * just cancels the timer. Works for both real entries and virtual default-meal
 * items (which materialize on commit).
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
  if (p.sent && !p.failed) return;
  clearTimeout(p.timer);
  p.sent = true;
  p.failed = false;
  emit();
  try {
    if (p.fromDefault && p.defaultItemId) {
      await api.materializeDefaultItem({
        slotId: p.slotId,
        date: p.date,
        defaultItemId: p.defaultItemId,
        action: 'delete',
      });
    } else {
      await api.deleteEntry(p.id);
    }
    await client?.invalidateQueries({ queryKey: keys.day(p.date) });
    void client?.invalidateQueries({ queryKey: ['summary'] });
    void client?.invalidateQueries({ queryKey: ['recent'] });
    pending = pending.filter((q) => q !== p);
    emit();
  } catch {
    p.failed = true;
    emit();
    showToast(`Couldn't remove ${p.food}.`, {
      tone: 'error',
      durationMs: 10_000,
      actionLabel: 'Retry',
      onAction: () => {
        void commit(p);
      },
    });
  }
}

export function removeEntry(
  qc: QueryClient,
  entry: Pick<
    LogEntryResponse,
    'id' | 'slotId' | 'fromDefault' | 'defaultItemId' | 'food'
  >,
  date: string,
) {
  client = qc;
  if (pending.some((p) => p.id === entry.id)) return;
  const p: Pending = {
    id: entry.id,
    food: entry.food.name,
    date,
    fromDefault: entry.fromDefault,
    slotId: entry.slotId,
    defaultItemId: entry.defaultItemId,
    sent: false,
    failed: false,
    timer: setTimeout(() => void commit(p), UNDO_MS),
  };
  pending.push(p);
  emit();
}

/** Bring back everything still waiting. */
export function undoRemovals() {
  for (const p of pending) if (!p.sent) clearTimeout(p.timer);
  pending = pending.filter((p) => p.sent && !p.failed);
  emit();
}

export function commitRemovals() {
  for (const p of pending) void commit(p);
}

// Intentionally do NOT commit removals on visibilitychange so delete undo survives
// brief phone lock or backgrounding.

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

/** The day without the given entries, eaten & planned totals summed again. */
export function without(day: DayResponse, ids: string): DayResponse {
  const hide = new Set(ids.split(','));
  const slots = day.slots.map((slot) => ({
    ...slot,
    entries: slot.entries.filter((e) => !hide.has(e.id)),
  }));
  const all = slots.flatMap((s) => s.entries);
  const eaten = sumNutrients(all.filter((e) => e.status === 'eaten'));
  const planned = sumNutrients(all);
  return {
    ...day,
    slots,
    totals: planned,
    eaten,
    planned,
    missing: missingNutrients(all),
    goal: day.goal
      ? {
          ...day.goal,
          remaining: goalRemaining(day.goal.targets, planned),
          eatenRemaining: goalRemaining(day.goal.targets, eaten),
        }
      : null,
  };
}
