import type { DayResponse, DaySummaryResponse } from '@eats/shared';
import { useSyncExternalStore } from 'react';

const DAY_PREFIX = 'bt:snap:day:';
const SUMMARY_PREFIX = 'bt:snap:summary:';
const MAX_CACHED_DAYS = 7;

export interface OfflineSnapshotState {
  isOnline: boolean;
  usingSnapshot: boolean;
}

let state: OfflineSnapshotState = {
  isOnline: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  usingSnapshot: false,
};

const listeners = new Set<() => void>();
function emit(patch: Partial<OfflineSnapshotState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export function saveDaySnapshot(date: string, day: DayResponse): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(`${DAY_PREFIX}${date}`, JSON.stringify(day));
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(DAY_PREFIX)) keys.push(k);
    }
    if (keys.length > MAX_CACHED_DAYS) {
      keys.sort();
      for (const k of keys.slice(0, keys.length - MAX_CACHED_DAYS)) {
        localStorage.removeItem(k);
      }
    }
    if (state.usingSnapshot) emit({ usingSnapshot: false });
  } catch {
    // Ignore storage quota errors.
  }
}

export function loadDaySnapshot(date: string): DayResponse | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${DAY_PREFIX}${date}`);
    if (!raw) return null;
    emit({ usingSnapshot: true });
    return JSON.parse(raw) as DayResponse;
  } catch {
    return null;
  }
}

export function saveSummarySnapshot(
  from: string,
  to: string,
  summary: DaySummaryResponse[],
): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(`${SUMMARY_PREFIX}${from}:${to}`, JSON.stringify(summary));
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(SUMMARY_PREFIX)) keys.push(k);
    }
    if (keys.length > 4) {
      keys.sort();
      for (const k of keys.slice(0, keys.length - 4)) {
        localStorage.removeItem(k);
      }
    }
  } catch {
    // Ignore storage quota errors.
  }
}

export function loadSummarySnapshot(
  from: string,
  to: string,
): DaySummaryResponse[] | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${SUMMARY_PREFIX}${from}:${to}`);
    if (!raw) return null;
    emit({ usingSnapshot: true });
    return JSON.parse(raw) as DaySummaryResponse[];
  } catch {
    return null;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => emit({ isOnline: true, usingSnapshot: false }));
  window.addEventListener('offline', () => emit({ isOnline: false }));
}

export function useOfflineSnapshotState(): OfflineSnapshotState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => state,
  );
}
