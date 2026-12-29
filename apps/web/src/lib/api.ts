import type {
  ApplySavedMealBody,
  BarcodeLookupResponse,
  BarcodeScanItem,
  BiometricEntryResponse,
  BulkFoodsBody,
  BulkFoodsResponse,
  ConfirmSlotBody,
  CopyLogBody,
  CreateFoodBody,
  CreateLogBatchBody,
  CreateLogBody,
  CreateMealSlotBody,
  CreateSavedMealBody,
  CurationQueueResponse,
  DayNoteResponse,
  DayResponse,
  DaySummaryResponse,
  DefaultMealResponse,
  DefaultOverrideBody,
  DuplicateGroupResponse,
  EnqueueVoicePendingBody,
  EntryStatus,
  FatSecretStatus,
  FoodResponse,
  FoodSearchResponse,
  GoalBody,
  GoalsResponse,
  GoalTargets,
  HealthExportResponse,
  HealthMetricEntryResponse,
  HealthSyncStatusResponse,
  HistoryImportBody,
  HistoryImportResponse,
  IconCandidatesResponse,
  LabelScanResponse,
  LogEntryResponse,
  LogMealBody,
  LogMealResponse,
  MaterializeDefaultItemBody,
  MealPhotoScanBody,
  MealPhotoScanResponse,
  MealSlotResponse,
  MyFoodResponse,
  ProfileBody,
  QuickAddBody,
  ExternalSource,
  RepeatYesterdayBody,
  RepeatYesterdayResponse,
  SaveDefaultMealBody,
  SavedMealResponse,
  SuggestResponse,
  UpdateFoodPrefsBody,
  UpdateMealSlotBody,
  UpsertBiometricBody,
  UpdateSavedMealBody,
  UserResponse,
  UsualsResponse,
  VoiceParseBody,
  VoiceParseResponse,
  VoicePendingQueueResponse,
  VoiceTranscribeBody,
  VoiceTranscribeResponse,
  WeightEntryResponse,
} from '@eats/shared';
import {
  clearOfflineSnapshots,
  isOfflineReadOnly,
  loadDaySnapshot,
  loadMeSnapshot,
  loadSummarySnapshot,
  saveDaySnapshot,
  saveMeSnapshot,
  saveSummarySnapshot,
} from './offlineSnapshot.ts';

/** An API error carrying the server's message, which is written for humans. */
export class ApiError extends Error {
  // Declared explicitly rather than as a constructor parameter property:
  // erasableSyntaxOnly forbids those, and that flag is what lets Node run
  // this TypeScript without a build step.
  readonly status: number;
  /** True when a reverse proxy (e.g. Cloudflare Access) intercepted the API call to sign in. */
  readonly requiresAccessAuth: boolean;
  /** True when the request timed out (server may still have committed the write). */
  readonly isTimeout: boolean;

  constructor(message: string, status: number, requiresAccessAuth = false, isTimeout = false) {
    super(message);
    this.status = status;
    this.requiresAccessAuth = requiresAccessAuth;
    this.isTimeout = isTimeout;
  }
}

const ACCESS_REAUTH_GUARD = 'body-tracker:access-reauth';
const ACCESS_REAUTH_COOLDOWN_MS = 30_000;

export function accessReauthUrl(): string {
  const next =
    typeof window !== 'undefined'
      ? `${window.location.pathname}${window.location.search}`
      : '/';
  return `/api/auth/reauth?next=${encodeURIComponent(next || '/')}`;
}

/**
 * Triggers a top-level navigation to /api/auth/reauth (bypassing the PWA
 * service worker) so Cloudflare Access can re-authenticate the browser and
 * return to the current route. Throttled to avoid redirect loops.
 */
function triggerAccessReauth(): void {
  if (typeof window === 'undefined') return;
  try {
    const last = Number(sessionStorage.getItem(ACCESS_REAUTH_GUARD) ?? '0');
    if (Date.now() - last < ACCESS_REAUTH_COOLDOWN_MS) return;
    sessionStorage.setItem(ACCESS_REAUTH_GUARD, String(Date.now()));
  } catch {
    // sessionStorage unavailable; still allow navigation.
  }
  window.location.assign(accessReauthUrl());
}

/**
 * Long enough for a slow phone connection, short enough to be an answer.
 *
 * Without one, fetch waits indefinitely, and a host that accepts the
 * connection but never replies -- a wedged server rather than a missing one
 * -- leaves every query pending forever. That is a spinner that never
 * resolves, which tells you nothing; a timeout at least becomes an error the
 * app can show.
 */
const TIMEOUT_MS = 15_000;

async function request<T>(
  path: string,
  init: RequestInit = {},
  timeoutMs = TIMEOUT_MS,
): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  if (
    method !== 'GET' &&
    method !== 'HEAD' &&
    path !== '/auth/login' &&
    path !== '/auth/register' &&
    path !== '/auth/logout' &&
    isOfflineReadOnly()
  ) {
    throw new ApiError(
      'Offline — viewing a cached snapshot (read-only). Reconnect to save changes.',
      0,
    );
  }
  let res: Response;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal =
    init.signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([init.signal, timeoutSignal])
      : init.signal ?? timeoutSignal;
  try {
    res = await fetch(`/api${path}`, {
      ...init,
      signal,
      credentials: 'same-origin',
      redirect: 'manual',
      headers:
        init.body === undefined || init.body instanceof FormData
          ? init.headers
          : { 'content-type': 'application/json', ...init.headers },
    });
  } catch (err) {
    if (init.signal?.aborted) throw err;
    const timedOut = err instanceof DOMException && err.name === 'TimeoutError';
    throw new ApiError(
      timedOut
        ? "The server isn't responding. Checking whether it landed…"
        : "Can't reach the server. Check your connection.",
      0,
      false,
      timedOut,
    );
  }

  if (
    res.type === 'opaqueredirect' ||
    (res.status >= 300 && res.status < 400) ||
    (res.status !== 204 &&
      (res.headers.get('content-type') ?? '').toLowerCase().includes('text/html'))
  ) {
    triggerAccessReauth();
    throw new ApiError('Your access session expired. Sign in to continue.', 401, true);
  }

  if (res.status === 204) return undefined as T;

  const body = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    const message =
      body && typeof body === 'object' && 'error' in body
        ? String((body as { error: unknown }).error)
        : 'Something went wrong.';
    throw new ApiError(message, res.status);
  }
  return body as T;
}

/**
 * Stable idempotency keys across retries of the same logical action (Phase 13 WS2):
 * if a request fails with a timeout or network error (status 0), its key stays
 * cached so retrying the exact same payload sends the SAME Idempotency-Key.
 * Once a request succeeds (or fails with a deterministic 4xx), the key clears
 * so a later intentional repeat (e.g. logging a second banana) gets a fresh key.
 */
const pendingIdempotencyKeys = new Map<string, string>();

function newIdempotencyKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const get = <T>(path: string, signal?: AbortSignal) =>
  request<T>(path, signal ? { signal } : {});
const send = <T>(method: string, path: string, body?: unknown, idempotencyKey?: string) =>
  request<T>(path, {
    method,
    headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
async function sendIdempotent<T>(method: string, path: string, body?: unknown): Promise<T> {
  const sig = `${method}:${path}:${body === undefined ? '' : JSON.stringify(body)}`;
  const key = pendingIdempotencyKeys.get(sig) ?? newIdempotencyKey();
  pendingIdempotencyKeys.set(sig, key);
  try {
    const res = await send<T>(method, path, body, key);
    pendingIdempotencyKeys.delete(sig);
    return res;
  } catch (err) {
    // Keep the key on network/timeout/5xx so a retry deduplicates; clear on 4xx.
    if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
      pendingIdempotencyKeys.delete(sig);
    }
    throw err;
  }
}

export const api = {
  me: async () => {
    try {
      const user = await get<UserResponse>('/auth/me');
      saveMeSnapshot(user);
      return user;
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) {
        const snap = loadMeSnapshot();
        if (snap) return snap;
      }
      throw err;
    }
  },
  login: async (body: { email: string; password: string }) => {
    const user = await send<UserResponse>('POST', '/auth/login', body);
    clearOfflineSnapshots();
    saveMeSnapshot(user);
    return user;
  },
  register: async (body: {
    email: string;
    password: string;
    displayName: string;
    inviteCode: string;
  }) => {
    const user = await send<UserResponse>('POST', '/auth/register', body);
    clearOfflineSnapshots();
    saveMeSnapshot(user);
    return user;
  },
  logout: async () => {
    clearOfflineSnapshots();
    return send<{ ok: boolean }>('POST', '/auth/logout');
  },

  day: async (date: string, signal?: AbortSignal) => {
    try {
      const data = await get<DayResponse>(`/log?date=${date}`, signal);
      saveDaySnapshot(date, data);
      return data;
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) {
        const snap = loadDaySnapshot(date);
        if (snap) return snap;
      }
      throw err;
    }
  },
  summary: async (from: string, to: string, signal?: AbortSignal) => {
    try {
      const data = await get<DaySummaryResponse[]>(
        `/log/summary?from=${from}&to=${to}`,
        signal,
      );
      saveSummarySnapshot(from, to, data);
      return data;
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) {
        const snap = loadSummarySnapshot(from, to);
        if (snap) return snap;
      }
      throw err;
    }
  },
  addEntry: (body: CreateLogBody) => sendIdempotent<LogEntryResponse>('POST', '/log', body),
  addEntries: (body: CreateLogBatchBody) =>
    sendIdempotent<LogEntryResponse[]>('POST', '/log/batch', body),
  logMeal: (body: LogMealBody) => sendIdempotent<LogMealResponse>('POST', '/log/meal', body),
  updateEntry: (
    id: string,
    body: {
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
    },
  ) => send<LogEntryResponse>('PATCH', `/log/${id}`, body),
  deleteEntry: (id: string) => send<{ ok: boolean }>('DELETE', `/log/${id}`),
  quickAdd: (body: QuickAddBody) =>
    sendIdempotent<LogEntryResponse>('POST', '/log/quick-add', body),
  setDayNote: (date: string, note: string | null) =>
    send<DayNoteResponse>('PUT', '/log/day-note', { date, note }),
  voiceTranscribe: (body: VoiceTranscribeBody) =>
    request<VoiceTranscribeResponse>(
      '/log/voice/transcribe',
      { method: 'POST', body: JSON.stringify(body) },
      45_000,
    ),
  voiceParse: (body: VoiceParseBody) =>
    request<VoiceParseResponse>(
      '/log/voice/parse',
      { method: 'POST', body: JSON.stringify(body) },
      45_000,
    ),
  voicePending: (signal?: AbortSignal) =>
    get<VoicePendingQueueResponse>('/log/voice/pending', signal),
  enqueueVoicePending: (body: EnqueueVoicePendingBody) =>
    send<{ groupId: string; count: number }>('POST', '/log/voice/pending', body),
  approveVoicePending: (id: string) =>
    send<{ ok: boolean; entryId: string; foodId: string; loggedOn: string }>(
      'POST',
      `/log/voice/pending/${id}/approve`,
    ),
  dismissVoicePending: (id: string) =>
    send<{ ok: boolean }>('DELETE', `/log/voice/pending/${id}`),
  approveAllVoicePending: () =>
    send<{ approved: number; failed: number; dates: string[] }>(
      'POST',
      '/log/voice/pending/approve-all',
    ),
  voiceUndo: (entryIds: string[]) =>
    send<{ ok: boolean; deleted: number }>('POST', '/log/voice/undo', { entryIds }),
  confirmSlot: (body: ConfirmSlotBody) =>
    sendIdempotent<{ ok: boolean }>('POST', '/log/confirm-slot', body),
  copyLog: (body: CopyLogBody) =>
    sendIdempotent<{ copied: number; days: number }>('POST', '/log/copy', body),
  repeatYesterday: (body: RepeatYesterdayBody) =>
    sendIdempotent<RepeatYesterdayResponse>('POST', '/log/repeat-yesterday', body),
  occupiedDates: (
    from: string,
    to: string,
    opts?: { slotId?: string; slotIds?: string[] },
    signal?: AbortSignal,
  ) => {
    const qs = new URLSearchParams({ from, to });
    if (opts?.slotId) qs.set('slotId', opts.slotId);
    else if (opts?.slotIds && opts.slotIds.length > 0) qs.set('slotIds', opts.slotIds.join(','));
    return get<{ occupiedDates: string[] }>(`/log/occupied?${qs.toString()}`, signal);
  },
  overrideDefault: (body: DefaultOverrideBody) =>
    send<{ ok: boolean }>('POST', '/log/defaults/override', body),
  materializeDefaultItem: (body: MaterializeDefaultItemBody) =>
    sendIdempotent<{ ok: boolean; entryId: string | null }>('POST', '/log/defaults/materialize', body),

  mealSlots: (includeArchived = false) =>
    get<MealSlotResponse[]>(
      `/meal-slots${includeArchived ? '?includeArchived=true' : ''}`,
    ),
  createMealSlot: (body: CreateMealSlotBody) =>
    send<MealSlotResponse>('POST', '/meal-slots', body),
  updateMealSlot: (id: string, body: UpdateMealSlotBody) =>
    send<MealSlotResponse>('PATCH', `/meal-slots/${id}`, body),
  deleteMealSlot: (id: string) =>
    send<{ ok: boolean; archived: boolean }>('DELETE', `/meal-slots/${id}`),
  reorderMealSlots: (ids: string[]) =>
    send<MealSlotResponse[]>('PUT', '/meal-slots/reorder', { ids }),

  defaultMeals: (date?: string) =>
    get<DefaultMealResponse[]>(`/default-meals${date ? `?date=${date}` : ''}`),
  defaultFreezePreview: () =>
    get<{ days: number; entries: number }>('/default-meals/freeze-preview'),
  saveDefaultMeal: (slotId: string, body: SaveDefaultMealBody) =>
    send<DefaultMealResponse>('PUT', `/default-meals/${slotId}`, body),

  savedMeals: () => get<SavedMealResponse[]>('/saved-meals'),
  createSavedMeal: (body: CreateSavedMealBody) =>
    send<SavedMealResponse>('POST', '/saved-meals', body),
  updateSavedMeal: (id: string, body: UpdateSavedMealBody) =>
    send<SavedMealResponse>('PATCH', `/saved-meals/${id}`, body),
  deleteSavedMeal: (id: string) => send<{ ok: boolean }>('DELETE', `/saved-meals/${id}`),
  applySavedMeal: (id: string, body: ApplySavedMealBody) =>
    sendIdempotent<{ logged: number; days: number }>('POST', `/saved-meals/${id}/apply`, body),

  searchFoods: (q: string, part: 'local' | 'remote', signal?: AbortSignal) =>
    get<FoodSearchResponse>(
      `/foods/search?q=${encodeURIComponent(q)}&part=${part}`,
      signal,
    ),
  recentFoods: (slotId?: string) =>
    get<FoodResponse[]>(`/foods/recent${slotId ? `?slotId=${slotId}` : ''}`),
  usuals: () => get<UsualsResponse>('/foods/usuals'),
  reorderPinnedFoods: (foodIds: string[]) =>
    send<{ ok: true }>('PUT', '/foods/pinned/reorder', { foodIds }),
  curationQueue: () => get<CurationQueueResponse>('/foods/curation-queue'),
  iconCandidates: (id: string) =>
    get<IconCandidatesResponse>(`/foods/${id}/icon-candidates`),
  updateFoodPrefs: (id: string, body: UpdateFoodPrefsBody) =>
    send<FoodResponse>('PATCH', `/foods/${id}/prefs`, body),
  suggest: (slotId: string, date: string, withIds: string[] = []) =>
    get<SuggestResponse>(
      `/foods/suggest?slotId=${slotId}&date=${date}` +
        (withIds.length ? `&with=${withIds.join(',')}` : ''),
    ),
  barcode: (code: string) => get<BarcodeLookupResponse>(`/foods/barcode/${code}`),
  assignBarcode: (code: string, foodId: string) =>
    send<FoodResponse>('PUT', `/foods/barcode/${code}`, { foodId }),
  barcodeScans: () => get<BarcodeScanItem[]>('/foods/scans'),
  autocompleteFoods: (q: string, limit = 8, signal?: AbortSignal) =>
    get<{ suggestions: string[] }>(
      `/foods/autocomplete?q=${encodeURIComponent(q)}&limit=${limit}`,
      signal,
    ),
  fatsecretStatus: () => get<FatSecretStatus>('/foods/fatsecret/status'),
  labelStatus: () =>
    get<{ enabled: boolean; provider: 'gemini' | 'anthropic' | null }>(
      '/foods/label/status',
    ),
  scanLabel: (body: {
    imageBase64: string;
    mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic';
  }) =>
    request<LabelScanResponse>(
      '/foods/label',
      { method: 'POST', body: JSON.stringify(body) },
      35_000,
    ),
  scanMealPhoto: (body: MealPhotoScanBody) =>
    request<MealPhotoScanResponse>(
      '/foods/meal-photo',
      { method: 'POST', body: JSON.stringify(body) },
      45_000,
    ),
  food: (id: string) => get<FoodResponse>(`/foods/${id}`),
  /** A USDA or FatSecret search hit, stored as a food and returned. */
  openExternal: (source: ExternalSource, sourceId: string) =>
    send<FoodResponse>('POST', '/foods/external', { source, sourceId }),
  myFoods: () => get<MyFoodResponse[]>('/foods/mine'),
  deleteFood: (id: string) => send<{ ok: true }>('DELETE', `/foods/${id}`),
  createFood: (body: CreateFoodBody) => send<FoodResponse>('POST', '/foods', body),
  updateFood: (id: string, body: CreateFoodBody) =>
    send<FoodResponse>('PATCH', `/foods/${id}`, body),
  uploadFoodPhoto: (id: string, dataUrl: string) =>
    send<{ ok: true }>('PUT', `/foods/${id}/photo`, { dataUrl }),
  deleteFoodPhoto: (id: string) => send<{ ok: true }>('DELETE', `/foods/${id}/photo`),
  duplicates: () => get<DuplicateGroupResponse[]>('/foods/duplicates'),
  mergeFoods: (sourceId: string, targetId: string) =>
    send<{ moved: number }>('POST', '/foods/merge', { sourceId, targetId }),
  bulkFoods: (body: BulkFoodsBody) =>
    send<BulkFoodsResponse>('POST', '/foods/bulk', body),
  brands: () => get<string[]>('/foods/brands'),

  /**
   * Fetched as a blob rather than linked to directly, so a failure surfaces in
   * the UI instead of replacing the app with a JSON error page.
   */
  exportData: async (): Promise<{ blob: Blob; filename: string }> => {
    const res = await fetch('/api/export', {
      credentials: 'same-origin',
      redirect: 'manual',
    });
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      triggerAccessReauth();
      throw new ApiError('Your access session expired. Sign in to continue.', 401, true);
    }
    if (!res.ok) {
      throw new ApiError('Could not prepare your export.', res.status);
    }
    const disposition = res.headers.get('content-disposition') ?? '';
    const match = disposition.match(/filename="([^"]+)"/);
    return {
      blob: await res.blob(),
      filename: match?.[1] ?? 'body-tracker-export.json',
    };
  },

  exportCsv: async (
    dataset: 'entries' | 'daily' | 'weights' | 'foods',
    opts?: { from?: string; to?: string },
  ): Promise<{ blob: Blob; filename: string }> => {
    const params = new URLSearchParams({ dataset });
    if (opts?.from) params.set('from', opts.from);
    if (opts?.to) params.set('to', opts.to);
    const res = await fetch(`/api/export/csv?${params.toString()}`, {
      credentials: 'same-origin',
      redirect: 'manual',
    });
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      triggerAccessReauth();
      throw new ApiError('Your access session expired. Sign in to continue.', 401, true);
    }
    if (!res.ok) {
      throw new ApiError('Could not prepare your CSV export.', res.status);
    }
    const disposition = res.headers.get('content-disposition') ?? '';
    const match = disposition.match(/filename="([^"]+)"/);
    return {
      blob: await res.blob(),
      filename: match?.[1] ?? `body-tracker-${dataset}.csv`,
    };
  },

  profile: () => get<ProfileBody>('/profile'),
  saveProfile: (body: ProfileBody) => send<ProfileBody>('PUT', '/profile', body),
  goals: () => get<GoalsResponse | null>('/goals'),
  saveGoals: (body: GoalBody) => send<GoalsResponse>('PUT', '/goals', body),
  tdee: (goal = 'maintain', kgPerWeek = 0.5) =>
    get<{
      tdee: number;
      bmr: number;
      weightKg: number;
      calories: number;
      dailyDelta: number;
      limited: boolean;
      /** Calories, fat, carbs, protein, with their default kinds. */
      suggested: GoalTargets;
    }>(`/tdee?goal=${goal}&kgPerWeek=${kgPerWeek}`),

  tokens: () =>
    get<
      {
        id: string;
        name: string;
        hint: string;
        lastUsedAt: string | null;
        createdAt: string;
      }[]
    >('/tokens'),
  tokenSuggestion: () => get<{ secret: string }>('/tokens/suggestion'),
  connections: () =>
    get<
      {
        clientId: string;
        clientName: string;
        connectedAt: string | null;
        lastUsedAt: string | null;
      }[]
    >('/connections'),
  disconnect: (clientId: string) =>
    send<{ ok: boolean }>('DELETE', `/connections/${clientId}`),
  createToken: (name: string, secret: string) =>
    send<{ id: string; secret: string }>('POST', '/tokens', { name, secret }),
  revokeToken: (id: string) => send<{ ok: boolean }>('DELETE', `/tokens/${id}`),

  latestWeightDates: (signal?: AbortSignal) =>
    get<{ latestMeasuredOn: string | null; latestScaleMeasuredOn: string | null }>(
      '/weights/latest',
      signal,
    ),
  weights: (from: string, to: string) =>
    get<WeightEntryResponse[]>(`/weights?from=${from}&to=${to}`),
  weightsAll: (from: string, to: string) =>
    get<WeightEntryResponse[]>(`/weights?from=${from}&to=${to}&all=true`),
  addWeight: (body: { measuredOn: string; weightKg: number }) =>
    send<WeightEntryResponse>('POST', '/weights', body),
  deleteWeight: (date: string) => send<{ ok: boolean }>('DELETE', `/weights/${date}`),
  deleteWeightById: (id: string) => send<{ ok: boolean }>('DELETE', `/weights/id/${id}`),

  nativeDevices: () =>
    get<{ devices: { id: string; name: string; lastSeenAt: string | null }[] }>('/native/status'),
  nativePairing: () => send<{ link: string; expiresAt: string }>('POST', '/native/pairings', {}),
  nativeForget: (id: string) => send<{ ok: boolean }>('DELETE', `/native/devices/${id}`),

  healthSyncStatus: () => get<HealthSyncStatusResponse>('/health-sync/status'),
  opsStatus: () =>
    get<{
      serverVersion: string;
      uptimeSec: number;
      dbOk: boolean;
      fatsecret: { edition: string; ipBlocked: boolean; lastError: string | null };
      usdaConfigured: boolean;
      labelReader: { enabled: boolean; provider: string | null };
      lastBackup: { filename: string; ageHours: number; sizeKb: number } | null;
      lastScaleReading: { measuredAt: string; ageHours: number } | null;
      listenerHeartbeat: {
        updatedAt: string;
        ageMinutes: number;
        status: string;
        lastError: string | null;
      } | null;
      diskFreeGb: number | null;
    }>('/ops/status'),
  healthMetrics: (from: string, to: string) =>
    get<HealthMetricEntryResponse[]>(`/health-sync/metrics?from=${from}&to=${to}`),
  healthExport: (date?: string) =>
    get<HealthExportResponse>(
      `/health-sync/export${date ? `?date=${encodeURIComponent(date)}` : ''}`,
    ),
  importWeightHistory: (body: HistoryImportBody) =>
    request<HistoryImportResponse>(
      '/health-sync/import-history',
      { method: 'POST', body: JSON.stringify(body) },
      60_000,
    ),

  biometrics: (from?: string, to?: string) => {
    const p = new URLSearchParams();
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    const qs = p.toString();
    return get<BiometricEntryResponse[]>(`/biometrics${qs ? `?${qs}` : ''}`);
  },
  upsertBiometric: (body: UpsertBiometricBody) =>
    send<BiometricEntryResponse>('POST', '/biometrics', body),
  deleteBiometric: (date: string) =>
    send<{ ok: boolean }>('DELETE', `/biometrics/${date}`),
};
