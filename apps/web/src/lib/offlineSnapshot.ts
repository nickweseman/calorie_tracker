import type {
  DayResponse,
  DaySummaryResponse,
  MealSlotResponse,
  UserResponse,
  UsualsResponse,
} from '@eats/shared';
import { useSyncExternalStore } from 'react';

const SNAP_PREFIX = 'bt:snap:';
const ME_KEY = 'bt:snap:me';
const MAX_CACHED_DAYS = 7;

let activeUserId = 'anon';

export function setOfflineUser(userId: string | null): void {
  activeUserId = userId ?? 'anon';
}

function dayPrefix(): string {
  return `${SNAP_PREFIX}${activeUserId}:day:`;
}

function summaryPrefix(): string {
  return `${SNAP_PREFIX}${activeUserId}:summary:`;
}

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

export function saveMeSnapshot(user: UserResponse): void {
  setOfflineUser(user.id);
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(ME_KEY, JSON.stringify(user));
  } catch {
    // ignore quota
  }
}

/** Read the cached user without flipping into offline-snapshot mode (for instant cold-start hydration). */
export function peekMeSnapshot(): UserResponse | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(ME_KEY);
    if (!raw) return null;
    const user = JSON.parse(raw) as UserResponse;
    if (user?.id) setOfflineUser(user.id);
    return user;
  } catch {
    return null;
  }
}

export function loadMeSnapshot(): UserResponse | null {
  const user = peekMeSnapshot();
  if (!user) return null;
  emit({ usingSnapshot: true });
  return user;
}

export function clearOfflineSnapshots(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(SNAP_PREFIX)) toRemove.push(k);
    }
    for (const k of toRemove) localStorage.removeItem(k);
    activeUserId = 'anon';
    emit({ usingSnapshot: false });
  } catch {
    // ignore
  }
}

export function saveDaySnapshot(date: string, day: DayResponse): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const prefix = dayPrefix();
    localStorage.setItem(`${prefix}${date}`, JSON.stringify(day));
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(prefix)) keys.push(k);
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

/** Read a cached day without flipping into offline-snapshot mode (for instant cold-start hydration). */
export function peekDaySnapshot(date: string): DayResponse | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${dayPrefix()}${date}`);
    if (!raw) return null;
    return JSON.parse(raw) as DayResponse;
  } catch {
    return null;
  }
}

export function loadDaySnapshot(date: string): DayResponse | null {
  const day = peekDaySnapshot(date);
  if (!day) return null;
  emit({ usingSnapshot: true });
  return day;
}

/** What the Add screen needs to draw its first frame. */
interface AddSnapshots {
  slots: MealSlotResponse[];
  usuals: UsualsResponse;
}

export function saveAddSnapshot<K extends keyof AddSnapshots>(
  key: K,
  data: AddSnapshots[K],
): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(`${SNAP_PREFIX}${activeUserId}:${key}`, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors.
  }
}

/** Read a cached Add list without flipping into offline-snapshot mode. */
export function peekAddSnapshot<K extends keyof AddSnapshots>(
  key: K,
): AddSnapshots[K] | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${SNAP_PREFIX}${activeUserId}:${key}`);
    return raw ? (JSON.parse(raw) as AddSnapshots[K]) : null;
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
    const prefix = summaryPrefix();
    localStorage.setItem(`${prefix}${from}:${to}`, JSON.stringify(summary));
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(prefix)) keys.push(k);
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
    const raw = localStorage.getItem(`${summaryPrefix()}${from}:${to}`);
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

export function isOfflineReadOnly(): boolean {
  return !state.isOnline || state.usingSnapshot;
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
