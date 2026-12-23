import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  addDays,
  computeAdaptiveExpenditure,
  goalRemaining,
  missingNutrients,
  sumNutrients,
  toDateKey,
  type AdaptiveExpenditureResult,
  type DayResponse,
  type EntryStatus,
  type UserResponse,
} from '@eats/shared';
import { useCallback, useEffect, useMemo } from 'react';
import { api, ApiError } from './api.ts';
import {
  clearOfflineSnapshots,
  peekAddSnapshot,
  peekDaySnapshot,
  peekMeSnapshot,
} from './offlineSnapshot.ts';
import { useHiddenOn, without } from './pendingRemoval.ts';

/**
 * How far back the weight chart looks. Exported so the prefetch and the page
 * agree on the query key -- warming a key nothing reads is worse than not
 * warming at all, since it costs a request and still leaves you waiting.
 */
export const WEIGHT_WINDOW_DAYS = 90;

/** Respect an explicit request not to spend bandwidth on speculation. */
function saveDataEnabled(): boolean {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } })
    .connection;
  return connection?.saveData === true;
}

export const keys = {
  me: ['me'] as const,
  day: (date: string) => ['day', date] as const,
  mealSlots: (includeArchived = false) =>
    ['meal-slots', includeArchived ? 'all' : 'active'] as const,
  defaultMeals: (date?: string) => ['default-meals', date ?? 'today'] as const,
  savedMeals: ['saved-meals'] as const,
  usuals: ['recent', 'usuals'] as const,
  curationQueue: ['foods', 'curation-queue'] as const,
  iconCandidates: (id: string) => ['foods', 'icon-candidates', id] as const,
  recent: (slotId?: string) => ['recent', slotId ?? 'any'] as const,
  // Under 'recent' so that logging anything refreshes it along with recents.
  suggest: (slotId: string, date: string, withIds: string[] = []) =>
    ['recent', 'suggest', slotId, date, ...withIds] as const,
  brands: ['brands'] as const,
  myFoods: ['foods', 'mine'] as const,
  barcodeScans: ['foods', 'scans'] as const,
  fatsecretStatus: ['foods', 'fatsecret', 'status'] as const,
  autocomplete: (q: string) => ['foods', 'autocomplete', q] as const,
  labelStatus: ['foods', 'label', 'status'] as const,
  search: (q: string, part: 'local' | 'remote') => ['search', q, part] as const,
  goals: ['goals'] as const,
  profile: ['profile'] as const,
  tdee: (goal: string, kgPerWeek: number) => ['tdee', goal, kgPerWeek] as const,
  weights: (from: string, to: string) => ['weights', from, to] as const,
  biometrics: (from?: string, to?: string) => ['biometrics', from ?? '', to ?? ''] as const,
  healthSyncStatus: ['health-sync', 'status'] as const,
  summary: (from: string, to: string) => ['summary', from, to] as const,
};

/** null means "definitely signed out", as opposed to "still loading". */
export function useMe(): UseQueryResult<UserResponse | null> {
  return useQuery({
    queryKey: keys.me,
    queryFn: async () => {
      try {
        return await api.me();
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          clearOfflineSnapshots();
          return null;
        }
        throw err;
      }
    },
    initialData: () => peekMeSnapshot() ?? undefined,
    initialDataUpdatedAt: 0,
    retry: false,
    staleTime: 5 * 60_000,
  });
}

/** The day as logged (including virtual default meals), less anything pending Undo. */
export function useDay(date: string) {
  const hidden = useHiddenOn(date);
  const select = useCallback(
    (day: DayResponse) => (hidden ? without(day, hidden) : day),
    [hidden],
  );
  return useQuery({
    queryKey: keys.day(date),
    queryFn: ({ signal }) => api.day(date, signal),
    initialData: () => peekDaySnapshot(date) ?? undefined,
    initialDataUpdatedAt: 0,
    select,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
}

export const useMealSlots = (includeArchived = false) =>
  useQuery({
    queryKey: keys.mealSlots(includeArchived),
    queryFn: () => api.mealSlots(includeArchived),
    // Last known slots on the first frame; age 0 so they are always refetched.
    initialData: () =>
      includeArchived ? undefined : (peekAddSnapshot('slots') ?? undefined),
    initialDataUpdatedAt: 0,
    staleTime: 60_000,
  });

export const useDefaultMeals = (date?: string) =>
  useQuery({
    queryKey: keys.defaultMeals(date),
    queryFn: () => api.defaultMeals(date),
  });

export const useSavedMeals = () =>
  useQuery({
    queryKey: keys.savedMeals,
    queryFn: api.savedMeals,
  });

export const useRecentFoods = (slotId?: string) =>
  useQuery({
    queryKey: keys.recent(slotId),
    queryFn: () => api.recentFoods(slotId),
  });

export const useUsuals = () =>
  useQuery({
    queryKey: keys.usuals,
    queryFn: api.usuals,
    initialData: () => peekAddSnapshot('usuals') ?? undefined,
    initialDataUpdatedAt: 0,
  });

/**
 * The history for suggesting foods at this meal slot: what it usually has,
 * what it starts with, and what goes with whatever is in it already.
 */
export const useSuggestions = (
  slotId: string | undefined,
  date: string,
  withIds: string[] = [],
) =>
  useQuery({
    queryKey: keys.suggest(slotId ?? '', date, withIds),
    queryFn: () => api.suggest(slotId!, date, withIds),
    enabled: Boolean(slotId),
    placeholderData: (previous, prevQuery) =>
      prevQuery?.queryKey[2] === slotId && prevQuery?.queryKey[3] === date
        ? previous
        : undefined,
  });

/** Brands change only when a food is added, so this can sit cached a long while. */
export const useBrands = () =>
  useQuery({
    queryKey: keys.brands,
    queryFn: api.brands,
    staleTime: 10 * 60_000,
  });

export const useGoals = () => useQuery({ queryKey: keys.goals, queryFn: api.goals });

export function useMaintenance(): number | null {
  const q = useQuery({
    queryKey: keys.tdee('maintain', 0),
    queryFn: () => api.tdee('maintain', 0),
    retry: false,
    staleTime: 60 * 60_000,
  });
  return q.data ? Math.round(q.data.tdee) : null;
}

/**
 * Read-only adaptive maintenance expenditure estimate over the rolling 28-day
 * window ending yesterday (complete eaten days + trend weight slope). Never
 * alters goals, targets, or weekly budget, and never takes activity as an input.
 */
export function useAdaptiveExpenditure(today: string): AdaptiveExpenditureResult {
  const from = addDays(today, -28);
  const staticKcal = useMaintenance();
  const summary = useQuery({
    queryKey: keys.summary(from, today),
    queryFn: ({ signal }) => api.summary(from, today, signal),
    staleTime: 5 * 60_000,
  });
  const weights = useQuery({
    queryKey: keys.weights(from, today),
    queryFn: () => api.weights(from, today),
    staleTime: 5 * 60_000,
  });
  return useMemo(
    () =>
      computeAdaptiveExpenditure({
        days: summary.data ?? [],
        weights: weights.data ?? [],
        today,
        staticMaintenanceKcal: staticKcal,
      }),
    [summary.data, weights.data, today, staticKcal],
  );
}

export const useProfile = () =>
  useQuery({ queryKey: keys.profile, queryFn: api.profile });

/**
 * Warm the tabs you have not opened yet.
 */
export function useWarmCache(enabled: boolean): void {
  const qc = useQueryClient();

  useEffect(() => {
    if (!enabled || saveDataEnabled()) return;

    // Defer warming until after the initial render + Today fetch settle.
    const timer = window.setTimeout(() => {
      void qc.prefetchQuery({
        queryKey: keys.mealSlots(false),
        queryFn: () => api.mealSlots(false),
      });
      void qc.prefetchQuery({ queryKey: keys.usuals, queryFn: api.usuals });
      void qc.prefetchQuery({ queryKey: keys.goals, queryFn: api.goals });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [enabled, qc]);
}

/**
 * Fetch the days either side of the one being viewed (past AND future), so
 * swiping between them lands on data that is already here.
 */
export function usePrefetchAdjacentDays(date: string): void {
  const qc = useQueryClient();

  useEffect(() => {
    if (saveDataEnabled()) return;
    const timer = window.setTimeout(() => {
      for (const neighbour of [addDays(date, -1), addDays(date, 1)]) {
        void qc.prefetchQuery({
          queryKey: keys.day(neighbour),
          queryFn: () => api.day(neighbour),
        });
      }
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [date, qc]);
}

/** Invalidate everything a change to the log can affect. */
export function useLogMutations(date: string) {
  const qc = useQueryClient();
  const settle = () => {
    void qc.invalidateQueries({ queryKey: keys.day(date) });
    void qc.invalidateQueries({ queryKey: ['summary'] });
    void qc.invalidateQueries({ queryKey: ['recent'] });
  };

  const refetchOnTimeout = (err: unknown) => {
    if (err instanceof ApiError && err.isTimeout) {
      void qc.invalidateQueries({ queryKey: keys.day(date) });
    }
  };

  const add = useMutation({
    mutationFn: api.addEntry,
    onSuccess: settle,
    onError: refetchOnTimeout,
  });

  /** A weighed plate, all at once or not at all. */
  const addMany = useMutation({
    mutationFn: api.addEntries,
    onSuccess: settle,
    onError: refetchOnTimeout,
  });

  const update = useMutation({
    mutationFn: (vars: {
      id: string;
      grams?: number;
      slotId?: string;
      meal?: string;
      status?: EntryStatus;
      loggedOn?: string;
      gramsEstimated?: boolean;
      eatenAt?: string;
      note?: string | null;
      expectedUpdatedAt?: string;
      foodId?: string;
      refreshNutrition?: boolean;
    }) => api.updateEntry(vars.id, vars),
    onSuccess: (_entry, vars) => {
      settle();
      if (vars.loggedOn) {
        void qc.invalidateQueries({ queryKey: keys.day(vars.loggedOn) });
      }
    },
    onError: refetchOnTimeout,
  });

  /** Log the same food again elsewhere, leaving the original alone. */
  const copy = useMutation({
    mutationFn: api.addEntry,
    onSuccess: (entry) => {
      settle();
      void qc.invalidateQueries({ queryKey: keys.day(entry.loggedOn) });
    },
  });

  /** Mark every planned entry in a meal slot on this date as eaten in one tap. */
  const confirmSlot = useMutation({
    mutationFn: (slotId: string) => api.confirmSlot({ slotId, date }),
    onSuccess: settle,
  });

  /** Skip or restore a slot's default meal for this single day. */
  const overrideDefault = useMutation({
    mutationFn: (vars: { slotId: string; mode: 'skip' | 'restore' }) =>
      api.overrideDefault({ slotId: vars.slotId, date, mode: vars.mode }),
    onSuccess: settle,
  });

  /** Materialize a single virtual default item to confirm, edit, or delete it. */
  const materializeDefault = useMutation({
    mutationFn: api.materializeDefaultItem,
    onSuccess: (_res, vars) => {
      settle();
      if (vars.loggedOn && vars.loggedOn !== date) {
        void qc.invalidateQueries({ queryKey: keys.day(vars.loggedOn) });
      }
    },
  });

  /** Copy a meal or a day to any date range (no 5-day limit). */
  const copyRange = useMutation({
    mutationFn: api.copyLog,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['day'] });
      void qc.invalidateQueries({ queryKey: ['summary'] });
    },
  });

  const remove = useMutation({
    mutationFn: api.deleteEntry,
    onMutate: async (id: string) => {
      await qc.cancelQueries({ queryKey: keys.day(date) });
      const previous = qc.getQueryData(keys.day(date));
      qc.setQueryData(keys.day(date), (old: unknown) => {
        if (!old || typeof old !== 'object') return old;
        const day = old as DayResponse;
        const slots = day.slots.map((s) => ({
          ...s,
          entries: s.entries.filter((e) => e.id !== id),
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
      });
      return { previous };
    },
    onError: (_e, _id, ctx) => {
      if (ctx?.previous) qc.setQueryData(keys.day(date), ctx.previous);
    },
    onSettled: settle,
  });

  const setDayNote = useMutation({
    mutationFn: (note: string | null) => api.setDayNote(date, note),
    onSuccess: (res) => {
      qc.setQueryData(keys.day(date), (old: unknown) => {
        if (!old || typeof old !== 'object') return old;
        return { ...(old as DayResponse), note: res.note };
      });
      void qc.invalidateQueries({ queryKey: keys.day(date) });
    },
  });

  return {
    add,
    addMany,
    update,
    copy,
    confirmSlot,
    overrideDefault,
    materializeDefault,
    copyRange,
    setDayNote,
    remove,
  };
}
