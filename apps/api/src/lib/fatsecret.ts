import {
  ALLERGEN_KEYS,
  DETAIL_NUTRIENTS,
  DIETARY_PREFERENCE_KEYS,
  FOOD_FORMS,
  MACRO_NUTRIENTS,
  round,
  type AllergenKey,
  type DetailPer100gKey,
  type DietaryPreferenceKey,
  type ExternalCandidate,
  type FatSecretStatus,
  type FoodAttributes,
  type FoodForm,
  type FoodImages,
  type MacroPer100gKey,
  type Per100g,
  type TriState,
} from '@eats/shared';
import {
  ExternalUnavailableError,
  MISS_TTL_MS,
  num,
  SEARCH_TTL_MS,
  servingLabel,
  TtlCache,
  type ExternalFood,
} from './external.ts';

/**
 * FatSecret Platform client (https://platform.fatsecret.com).
 *
 * Supports Premier Free (scopes: "basic premier barcode") with automatic,
 * zero-error fallback to Basic (scope: "basic") when FATSECRET_PREMIER=false
 * or if the wider scope is refused / revoked (error 14).
 *
 * Premier Free endpoints (verified live 2026-12-15):
 *   - GET /rest/foods/search/v6         (full servings, sub-categories, images/attributes when enabled)
 *   - GET /rest/food/v6                 (full servings + enriched metadata)
 *   - GET /rest/food/barcode/find-by-id/v3 (GTIN-13 barcode lookup)
 *   - GET /rest/food/autocomplete/v2    (search suggestions)
 *
 * Basic fallback endpoints:
 *   - GET /rest/server.api?method=foods.search
 *   - GET /rest/server.api?method=food.get.v4
 *
 * Attribution is required on both Basic and Premier Free: wherever FatSecret
 * results or foods are shown, the app displays "Powered by fatsecret".
 */

const TOKEN_URL = 'https://oauth.fatsecret.com/connect/token';
const BASIC_API_URL = 'https://platform.fatsecret.com/rest/server.api';
const REST_BASE = 'https://platform.fatsecret.com/rest';

/** Refresh the token this long before FatSecret says it expires. */
const TOKEN_MARGIN_MS = 60_000;

/** FatSecret's "Invalid IP address": the key has an IP allowlist without this PC on it. */
export const FS_ERROR_IP = 21;
/** "Invalid ID": the food_id or barcode names no food. */
const FS_ERROR_NO_SUCH_ID = 106;
/** "No food item found" for barcode lookup. */
const FS_ERROR_BARCODE_NOT_FOUND = 211;
/** Invalid or expired access token: fetch a new one and try once more. */
export const FS_ERROR_INVALID_TOKEN = 13;
/** Missing scope: downgrade cleanly to Basic without breaking search/logging. */
export const FS_ERROR_MISSING_SCOPE = 14;

/**
 * Where each of our nutrients is in a v4/v6 serving, in the unit FatSecret uses.
 * Measured amounts, not %DV: calcium/iron/sodium/cholesterol/potassium in mg,
 * vitamin D in mcg. A field FatSecret leaves out stays unknown (null).
 */
export const FATSECRET_FIELDS: Record<MacroPer100gKey | DetailPer100gKey, string | null> = {
  kcal100g: 'calories',
  fat100g: 'fat',
  carbs100g: 'carbohydrate',
  protein100g: 'protein',
  satFat100g: 'saturated_fat',
  transFat100g: 'trans_fat',
  cholesterolMg100g: 'cholesterol',
  sodiumMg100g: 'sodium',
  fiber100g: 'fiber',
  sugars100g: 'sugar',
  addedSugars100g: 'added_sugars',
  sugarAlcohols100g: null,
  allulose100g: null,
  vitaminDMcg100g: 'vitamin_d',
  calciumMg100g: 'calcium',
  ironMg100g: 'iron',
  potassiumMg100g: 'potassium',
  alcohol100g: null,
};

/** Grams in one of a metric_serving_unit: g, ml (taken as g), oz (weight). */
const GRAMS_PER: Record<string, number> = { g: 1, ml: 1, oz: 28.3495 };

const PREMIER_FLAGS: Record<string, string> = {
  flag_default_serving: 'true',
  include_food_images: 'true',
  include_food_attributes: 'true',
  include_sub_categories: 'true',
  include_food_classification_data: 'true',
  include_nutrient_content_tags: 'true',
};

type Serving = Record<string, unknown>;

/** FatSecret sends a lone item as an object and several as an array. */
const many = <T>(v: T | T[] | undefined | null): T[] =>
  v === undefined || v === null ? [] : Array.isArray(v) ? v : [v];

/** A serving's weight in grams, or null when it has no metric amount. */
export function servingGrams(s: Serving): number | null {
  const amount = num(s.metric_serving_amount);
  const per = GRAMS_PER[String(s.metric_serving_unit ?? '').trim().toLowerCase()];
  if (amount === undefined || per === undefined || !(amount > 0)) return null;
  const g = amount * per;
  return g > 0 && g <= 5000 ? g : null;
}

/** One serving's values scaled by `factor`; null if a macro is missing. */
function valuesOf(s: Serving, factor: number): Per100g | null {
  const out = {} as Per100g;
  for (const m of MACRO_NUTRIENTS) {
    const v = num(s[FATSECRET_FIELDS[m.per100g]!]);
    if (v === undefined || v < 0) return null;
    out[m.per100g] = m.key === 'kcal' ? round(v * factor, 0) : round(v * factor, 2);
  }
  for (const d of DETAIL_NUTRIENTS) {
    const field = FATSECRET_FIELDS[d.per100g];
    const v = field ? num(s[field]) : undefined;
    out[d.per100g] = v !== undefined && v >= 0 ? round(v * factor, 2) : null;
  }
  return out;
}

const plausible = (p: Per100g): boolean =>
  [...MACRO_NUTRIENTS, ...DETAIL_NUTRIENTS].every((n) => {
    const v = p[n.per100g];
    return v === null || v <= n.max100g;
  });

/** "100 g", "1 g", "30 ml": a weight, not a portion worth listing. */
const isPlainWeight = (label: string) => /^\d+(\.\d+)?\s*(g|ml)$/i.test(label.trim());

/** Map FatSecret's tri-state flag ("1" / "0" / "-1") strictly. Unknown stays 'unknown'. */
export function parseTriState(raw: unknown): TriState {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === '1' || s === 'true') return 'yes';
  if (s === '0' || s === 'false') return 'no';
  return 'unknown';
}

const ALLERGEN_SET = new Set<string>(ALLERGEN_KEYS);
const PREFERENCE_SET = new Set<string>(DIETARY_PREFERENCE_KEYS);
const FOOD_FORM_SET = new Set<string>(FOOD_FORMS);

/**
 * Parse enriched Premier fields (images, tri-state allergens & dietary preferences,
 * classification/sub-categories, food form, nutrient content tags).
 * Returns null when none of these fields are present on the response.
 */
export function parseFatSecretAttributes(raw: Record<string, unknown>): FoodAttributes | null {
  let hasAny = false;
  const attrs: FoodAttributes = {};

  // 1. Images (food_images.food_image: array of { image_url, image_type })
  const rawImages = many(
    (raw.food_images as { food_image?: Record<string, unknown> | Record<string, unknown>[] } | undefined)
      ?.food_image,
  );
  if (rawImages.length > 0) {
    const urls = rawImages
      .map((img) => ({
        url: typeof img.image_url === 'string' ? img.image_url.trim() : '',
        type: String(img.image_type ?? ''),
      }))
      .filter((x) => /^https?:\/\//i.test(x.url));
    if (urls.length > 0) {
      const images: FoodImages = {};
      for (const u of urls) {
        if (/72x72|100x100|small|thumb/i.test(u.url) || u.type === '0') {
          images.thumb ??= u.url;
        } else if (/400x400|medium/i.test(u.url) || u.type === '1') {
          images.medium ??= u.url;
        } else if (/1024x1024|large/i.test(u.url) || u.type === '2') {
          images.large ??= u.url;
        }
      }
      // Fallback assignment if URLs didn't match known size patterns
      if (!images.thumb && !images.medium && !images.large) {
        images.thumb = urls[0]!.url;
        if (urls[1]) images.medium = urls[1].url;
        if (urls[2]) images.large = urls[2].url;
      }
      attrs.images = images;
      hasAny = true;
    }
  }

  // 2. Allergens & dietary preferences (strictly tri-state)
  const rawAttrs = raw.food_attributes as
    | {
        allergens?: { allergen?: Record<string, unknown> | Record<string, unknown>[] };
        preferences?: { preference?: Record<string, unknown> | Record<string, unknown>[] };
      }
    | undefined;

  const rawAllergens = many(rawAttrs?.allergens?.allergen);
  if (rawAllergens.length > 0) {
    const allergens: Partial<Record<AllergenKey, TriState>> = {};
    for (const a of rawAllergens) {
      const key = String(a.name ?? '').trim().toLowerCase();
      if (ALLERGEN_SET.has(key)) {
        allergens[key as AllergenKey] = parseTriState(a.value);
      }
    }
    if (Object.keys(allergens).length > 0) {
      attrs.allergens = allergens;
      hasAny = true;
    }
  }

  const rawPrefs = many(rawAttrs?.preferences?.preference);
  if (rawPrefs.length > 0) {
    const preferences: Partial<Record<DietaryPreferenceKey, TriState>> = {};
    for (const p of rawPrefs) {
      const key = String(p.name ?? '').trim().toLowerCase();
      if (PREFERENCE_SET.has(key)) {
        preferences[key as DietaryPreferenceKey] = parseTriState(p.value);
      }
    }
    if (Object.keys(preferences).length > 0) {
      attrs.preferences = preferences;
      hasAny = true;
    }
  }

  // 3. Classification hierarchy + sub-categories + food form
  const categories: string[] = [];
  const pushCat = (v: unknown) => {
    const s = typeof v === 'string' ? v.trim() : '';
    if (s && !categories.some((c) => c.toLowerCase() === s.toLowerCase())) {
      categories.push(s);
    }
  };
  const cls = (raw.food_classification ?? raw.food_classifications) as
    | Record<string, unknown>
    | undefined;
  if (cls && typeof cls === 'object') {
    for (const levelKey of ['level_1', 'level_2', 'level_3', 'category', 'sub_category']) {
      const val = cls[levelKey];
      if (typeof val === 'string') pushCat(val);
      else if (val && typeof val === 'object' && 'name' in val) {
        pushCat((val as { name?: unknown }).name);
      }
    }
    const levels = many(
      (cls.classification_levels as { level?: unknown } | undefined)?.level as
        | Record<string, unknown>
        | Record<string, unknown>[]
        | undefined,
    );
    for (const lvl of levels) {
      pushCat(typeof lvl === 'string' ? lvl : (lvl as { name?: unknown })?.name);
    }
    const formRaw = String(cls.food_form ?? raw.food_form ?? '').trim().toLowerCase();
    if (FOOD_FORM_SET.has(formRaw)) {
      attrs.foodForm = formRaw as FoodForm;
      hasAny = true;
    }
  } else if (typeof raw.food_form === 'string') {
    const formRaw = raw.food_form.trim().toLowerCase();
    if (FOOD_FORM_SET.has(formRaw)) {
      attrs.foodForm = formRaw as FoodForm;
      hasAny = true;
    }
  }

  const subCats = many(
    (raw.food_sub_categories as { food_sub_category?: string | string[] } | undefined)
      ?.food_sub_category,
  );
  for (const sc of subCats) pushCat(sc);

  if (categories.length > 0) {
    attrs.categories = categories.slice(0, 8);
    hasAny = true;
  }

  // 4. Nutrient content tags
  const rawTags = many(
    (raw.nutrient_content_tags as
      | { nutrient_content_tag?: Record<string, unknown> | Record<string, unknown>[] | string | string[] }
      | undefined)?.nutrient_content_tag,
  );
  if (rawTags.length > 0) {
    const tags: string[] = [];
    for (const t of rawTags) {
      const label =
        typeof t === 'string'
          ? t.trim()
          : typeof t === 'object' && t !== null
            ? String((t as { name?: unknown; tag?: unknown; label?: unknown }).name ??
                (t as { tag?: unknown }).tag ??
                (t as { label?: unknown }).label ??
                '').trim()
            : '';
      if (label && !tags.some((x) => x.toLowerCase() === label.toLowerCase())) {
        tags.push(label);
      }
    }
    if (tags.length > 0) {
      attrs.nutrientTags = tags.slice(0, 10);
      hasAny = true;
    }
  }

  return hasAny ? attrs : null;
}

/**
 * Format a compact canonical-order macro line (calories, fat, carbs, protein)
 * from a Premier v6 search food's servings, so search rows show macros without
 * an extra fetch per row.
 */
function summaryFromServings(servings: Serving[]): string | null {
  if (servings.length === 0) return null;
  const isDefault = (s: Serving) => String(s.is_default ?? '') === '1';
  const ordered = [...servings.filter(isDefault), ...servings.filter((s) => !isDefault(s))];

  for (const s of ordered) {
    const g = servingGrams(s);
    if (g === null) continue;
    const per100g = valuesOf(s, 100 / g);
    if (!per100g || !plausible(per100g)) continue;
    const kcal = Math.round(per100g.kcal100g);
    const fat = round(per100g.fat100g, 1);
    const carbs = round(per100g.carbs100g, 1);
    const pro = round(per100g.protein100g, 1);
    return `${kcal} kcal · F ${fat}g · C ${carbs}g · P ${pro}g / 100 g`;
  }

  const first = ordered[0]!;
  const perServing = valuesOf(first, 1);
  if (!perServing) return null;
  const desc = servingLabel(String(first.serving_description ?? '1 serving')) || '1 serving';
  return `${Math.round(perServing.kcal100g)} kcal · F ${round(perServing.fat100g, 1)}g · C ${round(perServing.carbs100g, 1)}g · P ${round(perServing.protein100g, 1)}g (${desc})`;
}

/**
 * A food.get (v4 or v6) or barcode/find-by-id (v3) `food` as ours.
 *
 * Per 100 g comes from a serving with a metric weight: the default one if
 * FatSecret marks one, else the first, else any other whose values scale to
 * something possible. Every serving with a weight becomes a portion.
 *
 * With no weight on any serving (some restaurant items), the food is stored
 * grams-unknown: the per-100 g columns hold one serving's values and its only
 * serving is a nominal "1 serving" = 100 g (docs/data-model.md).
 */
export function mapFatSecretFood(raw: unknown, barcode: string | null = null): ExternalFood | null {
  if (!raw || typeof raw !== 'object') return null;
  const f = raw as Record<string, unknown>;
  const id = String(f.food_id ?? '').trim();
  const name = typeof f.food_name === 'string' ? f.food_name.trim() : '';
  if (!/^\d+$/.test(id) || !name) return null;
  const brand = typeof f.brand_name === 'string' && f.brand_name.trim() ? f.brand_name.trim() : null;
  const servings = many((f.servings as { serving?: Serving | Serving[] } | undefined)?.serving);
  if (servings.length === 0) return null;

  const attributes = parseFatSecretAttributes(f);
  const isDefault = (s: Serving) => String(s.is_default ?? '') === '1';
  const ordered = [...servings.filter(isDefault), ...servings.filter((s) => !isDefault(s))];

  const base = {
    source: 'fatsecret' as const,
    sourceId: id,
    name,
    brand,
    barcode,
    attributes,
  };

  for (const s of ordered) {
    const g = servingGrams(s);
    if (g === null) continue;
    const per100g = valuesOf(s, 100 / g);
    if (!per100g || !plausible(per100g)) continue;
    const portions: { label: string; grams: number }[] = [];
    for (const p of servings) {
      const pg = servingGrams(p);
      const label = servingLabel(String(p.serving_description ?? ''));
      if (pg === null || !label || isPlainWeight(label)) continue;
      if (portions.some((x) => x.label.toLowerCase() === label.toLowerCase())) continue;
      portions.push({ label, grams: round(pg, 1) });
    }
    return { ...base, per100g, gramsUnknown: false, servings: portions.slice(0, 8) };
  }

  // No usable weight anywhere: one serving's values, on a nominal 100 g.
  const per100g = valuesOf(ordered[0]!, 1);
  if (!per100g) return null;
  return { ...base, per100g, gramsUnknown: true, servings: [{ label: '1 serving', grams: 100 }] };
}

/** Normalize a scanned/typed barcode to FatSecret's GTIN-13 format (left-padded to 13 digits). */
export function toGtin13(code: string): string {
  const digits = code.replace(/\D/g, '');
  if (digits.length >= 13) return digits.slice(0, 14);
  return digits.padStart(13, '0');
}

export interface FatSecretClientOptions {
  clientId: string;
  clientSecret: string;
  /** Feature flag: when false, forces Basic mode (scope=basic, v4 endpoints). Defaults to true. */
  premier?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Where the one "add this PC's IP" or scope-downgrade warning goes. */
  warn?: (message: string) => void;
}

class MissingScopeError extends Error {}

export function createFatSecretClient(opts: FatSecretClientOptions) {
  const {
    clientId,
    clientSecret,
    premier = true,
    timeoutMs = 8000,
    fetchImpl = fetch,
    now = Date.now,
    warn = (m: string) => console.warn(m),
  } = opts;

  const searches = new TtlCache<ExternalCandidate[]>(SEARCH_TTL_MS, 300, now);
  const foods = new TtlCache<ExternalFood | null>(SEARCH_TTL_MS, 300, now);
  const barcodes = new TtlCache<ExternalFood | null>(SEARCH_TTL_MS, 300, now);
  const autocompletes = new TtlCache<string[]>(SEARCH_TTL_MS, 300, now);

  let token: { value: string; expiresAt: number; scopes: string[] } | null = null;
  let pending: Promise<{ value: string; expiresAt: number; scopes: string[] }> | null = null;
  let warnedIp = false;
  let warnedDowngrade = false;
  let runtimeDowngraded = false;
  let lastError: string | null = null;

  const wantPremier = () => premier && !runtimeDowngraded;

  async function requestToken(scope: string): Promise<{
    ok: boolean;
    status: number;
    accessToken?: string;
    expiresIn?: number;
    grantedScopes: string[];
    error?: string;
  }> {
    let res: Response;
    try {
      res = await fetchImpl(TOKEN_URL, {
        method: 'POST',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        },
        body: `grant_type=client_credentials&scope=${encodeURIComponent(scope)}`,
      });
    } catch (cause) {
      lastError = 'FatSecret token endpoint not responding.';
      throw new ExternalUnavailableError('FatSecret is not responding.', { cause });
    }
    const body = (await res.json().catch(() => null)) as {
      access_token?: string;
      expires_in?: number;
      scope?: string;
      error?: string;
    } | null;
    const grantedScopes =
      typeof body?.scope === 'string' && body.scope.trim()
        ? body.scope.trim().split(/\s+/).sort()
        : scope.split(/\s+/).sort();
    return {
      ok: res.ok && Boolean(body?.access_token),
      status: res.status,
      accessToken: body?.access_token,
      expiresIn: num(body?.expires_in),
      grantedScopes,
      error: body?.error,
    };
  }

  async function fetchToken(): Promise<{ value: string; expiresAt: number; scopes: string[] }> {
    if (wantPremier()) {
      const wider = await requestToken('basic premier barcode');
      if (wider.ok && wider.accessToken) {
        const ttl = (wider.expiresIn ?? 3600) * 1000;
        token = {
          value: wider.accessToken,
          expiresAt: now() + ttl - TOKEN_MARGIN_MS,
          scopes: wider.grantedScopes,
        };
        lastError = null;
        return token;
      }
      // Wider scope refused (e.g. invalid_scope / 400): fall back cleanly to Basic.
      if (wider.status === 400 || wider.error === 'invalid_scope') {
        runtimeDowngraded = true;
        if (!warnedDowngrade) {
          warnedDowngrade = true;
          warn(
            `FatSecret refused Premier scopes (${wider.error ?? wider.status}); falling back to Basic tier.`,
          );
        }
      } else {
        lastError = `FatSecret refused a token (${wider.status}).`;
        throw new ExternalUnavailableError(lastError);
      }
    }

    const basic = await requestToken('basic');
    if (!basic.ok || !basic.accessToken) {
      lastError = `FatSecret refused a token (${basic.status}).`;
      throw new ExternalUnavailableError(lastError);
    }
    const ttl = (basic.expiresIn ?? 3600) * 1000;
    token = {
      value: basic.accessToken,
      expiresAt: now() + ttl - TOKEN_MARGIN_MS,
      scopes: basic.grantedScopes,
    };
    lastError = null;
    return token;
  }

  /** The cached token, or a new one; concurrent callers share one request. */
  async function getToken(): Promise<{ value: string; expiresAt: number; scopes: string[] }> {
    if (token && now() < token.expiresAt) return token;
    pending ??= fetchToken().finally(() => {
      pending = null;
    });
    return pending;
  }

  async function callUrl(
    baseUrl: string,
    params: Record<string, string>,
    retried = false,
  ): Promise<unknown> {
    const url = new URL(baseUrl);
    for (const [k, v] of Object.entries({ ...params, format: 'json' })) {
      url.searchParams.set(k, v);
    }
    let res: Response;
    try {
      const tok = await getToken();
      res = await fetchImpl(url, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { Authorization: `Bearer ${tok.value}`, Accept: 'application/json' },
      });
    } catch (cause) {
      if (cause instanceof ExternalUnavailableError) throw cause;
      lastError = 'FatSecret is not responding.';
      throw new ExternalUnavailableError('FatSecret is not responding.', { cause });
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) {
      lastError = `FatSecret returned ${res.status}.`;
      throw new ExternalUnavailableError(lastError);
    }
    const error = body.error as { code?: unknown; message?: unknown } | undefined;
    if (error) {
      const code = num(error.code);
      if (code === FS_ERROR_IP) {
        if (!warnedIp) {
          warnedIp = true;
          warn(
            "FatSecret refused this PC's IP address (error 21): add this PC's public IP " +
              "to the FatSecret key's allowlist (platform.fatsecret.com -> API key -> IP " +
              'restrictions). FatSecret is left out of search until then.',
          );
        }
        lastError = 'FatSecret refused this IP address (error 21).';
        throw new ExternalUnavailableError(lastError);
      }
      if (code === FS_ERROR_NO_SUCH_ID || code === FS_ERROR_BARCODE_NOT_FOUND) return null;
      if (code === FS_ERROR_MISSING_SCOPE) {
        throw new MissingScopeError(
          `FatSecret missing scope (error 14): ${String(error.message ?? '')}`,
        );
      }
      if (code === FS_ERROR_INVALID_TOKEN && !retried) {
        token = null;
        return callUrl(baseUrl, params, true);
      }
      lastError = `FatSecret error ${code ?? '?'}: ${String(error.message ?? 'unknown')}`;
      throw new ExternalUnavailableError(lastError);
    }
    if (!res.ok) {
      lastError = `FatSecret returned ${res.status}.`;
      throw new ExternalUnavailableError(lastError);
    }
    warnedIp = false;
    lastError = null;
    return body;
  }

  function handleMissingScope(context: string) {
    runtimeDowngraded = true;
    token = null;
    if (!warnedDowngrade) {
      warnedDowngrade = true;
      warn(`FatSecret returned missing-scope (error 14) on ${context}; degrading to Basic tier.`);
    }
  }

  function hasPremierActive(): boolean {
    if (!wantPremier()) return false;
    return token ? token.scopes.includes('premier') : true;
  }

  function hasBarcodeActive(): boolean {
    if (!wantPremier()) return false;
    return token ? token.scopes.includes('barcode') : true;
  }

  function status(): FatSecretStatus {
    const scopes = token?.scopes ?? (wantPremier() ? ['basic', 'premier', 'barcode'] : ['basic']);
    const isPremier = wantPremier() && scopes.includes('premier');
    const isBarcode = wantPremier() && scopes.includes('barcode');
    return {
      configured: true,
      premierFlag: premier,
      edition: isPremier ? 'premier' : 'basic',
      scopes,
      barcodeEnabled: isBarcode,
      autocompleteEnabled: isPremier,
      lastError,
    };
  }

  async function searchBasic(query: string, limit: number): Promise<ExternalCandidate[]> {
    const body = (await callUrl(BASIC_API_URL, {
      method: 'foods.search',
      search_expression: query,
      max_results: String(limit),
    })) as { foods?: { food?: unknown } } | null;
    return many(body?.foods?.food as Record<string, unknown> | Record<string, unknown>[]).flatMap(
      (h) => {
        const id = String(h.food_id ?? '');
        const name = typeof h.food_name === 'string' ? h.food_name.trim() : '';
        if (!/^\d+$/.test(id) || !name) return [];
        const brand =
          typeof h.brand_name === 'string' && h.brand_name.trim() ? h.brand_name.trim() : null;
        const summary = typeof h.food_description === 'string' ? h.food_description : null;
        return [{ source: 'fatsecret' as const, sourceId: id, name, brand, summary, barcode: null }];
      },
    );
  }

  async function searchPremier(query: string, limit: number): Promise<ExternalCandidate[]> {
    const body = (await callUrl(`${REST_BASE}/foods/search/v6`, {
      search_expression: query,
      max_results: String(limit),
      ...PREMIER_FLAGS,
    })) as {
      foods_search?: { results?: { food?: unknown } };
      foods?: { food?: unknown };
    } | null;
    const rawList = body?.foods_search?.results?.food ?? body?.foods?.food;
    return many(rawList as Record<string, unknown> | Record<string, unknown>[]).flatMap((h) => {
      const id = String(h.food_id ?? '');
      const name = typeof h.food_name === 'string' ? h.food_name.trim() : '';
      if (!/^\d+$/.test(id) || !name) return [];
      const brand =
        typeof h.brand_name === 'string' && h.brand_name.trim() ? h.brand_name.trim() : null;
      const servings = many((h.servings as { serving?: Serving | Serving[] } | undefined)?.serving);
      const summary =
        summaryFromServings(servings) ??
        (typeof h.food_description === 'string' ? h.food_description : null);
      const attributes = parseFatSecretAttributes(h);
      return [
        {
          source: 'fatsecret' as const,
          sourceId: id,
          name,
          brand,
          summary,
          barcode: null,
          ...(attributes ? { attributes } : {}),
        },
      ];
    });
  }

  return {
    /** Current FatSecret edition & scope status (for startup logs & Settings). */
    status,

    /** Actively probe token scopes at startup (non-throwing). */
    async probe(): Promise<FatSecretStatus> {
      try {
        await getToken();
      } catch {
        // lastError already recorded
      }
      return status();
    },

    /** Search foods; uses Premier v6 (with macros + attributes) and falls back to Basic seamlessly. */
    async search(query: string, limit = 10): Promise<ExternalCandidate[]> {
      await getToken();
      const key = `${hasPremierActive() ? 'p' : 'b'}:${limit}:${query.trim().toLowerCase()}`;
      return searches.wrap(key, async () => {
        if (hasPremierActive()) {
          try {
            return await searchPremier(query, limit);
          } catch (err) {
            if (err instanceof MissingScopeError) {
              handleMissingScope('foods.search.v6');
              return searchBasic(query, limit);
            }
            throw err;
          }
        }
        return searchBasic(query, limit);
      });
    },

    /** One food with servings & enriched attributes; null when FatSecret has no such food. */
    async food(id: string): Promise<ExternalFood | null> {
      if (!/^\d+$/.test(id)) return null;
      await getToken();
      const key = `${hasPremierActive() ? 'p' : 'b'}:${id}`;
      return foods.wrap(key, async () => {
        if (hasPremierActive()) {
          try {
            const body = (await callUrl(`${REST_BASE}/food/v6`, {
              food_id: id,
              ...PREMIER_FLAGS,
            })) as { food?: unknown } | null;
            return mapFatSecretFood(body?.food);
          } catch (err) {
            if (err instanceof MissingScopeError) {
              handleMissingScope('food.get.v6');
            } else {
              throw err;
            }
          }
        }
        const body = (await callUrl(BASIC_API_URL, {
          method: 'food.get.v4',
          food_id: id,
        })) as { food?: unknown } | null;
        return mapFatSecretFood(body?.food);
      });
    },

    /**
     * Premier barcode lookup (`food/barcode/find-by-id/v3`).
     * Returns null when disabled, in Basic mode, or when no food matches.
     */
    async byBarcode(code: string): Promise<ExternalFood | null> {
      if (!wantPremier()) return null;
      await getToken();
      if (!hasBarcodeActive()) return null;
      const gtin13 = toGtin13(code);
      const cached = barcodes.get(gtin13);
      if (cached !== undefined) return cached;
      try {
        const body = (await callUrl(`${REST_BASE}/food/barcode/find-by-id/v3`, {
          barcode: gtin13,
          ...PREMIER_FLAGS,
        })) as { food?: unknown } | null;
        const mapped = mapFatSecretFood(body?.food, code);
        barcodes.set(gtin13, mapped, mapped ? SEARCH_TTL_MS : MISS_TTL_MS);
        return mapped;
      } catch (err) {
        if (err instanceof MissingScopeError) {
          handleMissingScope('food.find_id_for_barcode.v3');
          return null;
        }
        throw err;
      }
    },

    /**
     * Premier autocomplete (`food/autocomplete/v2`).
     * Returns [] in Basic mode or on any error so typing is never disrupted.
     */
    async autocomplete(query: string, limit = 8): Promise<string[]> {
      const trimmed = query.trim();
      if (trimmed.length < 2 || !wantPremier()) return [];
      const key = `${limit}:${trimmed.toLowerCase()}`;
      const cached = autocompletes.get(key);
      if (cached !== undefined) return cached;
      try {
        await getToken();
        if (!hasPremierActive()) return [];
        const body = (await callUrl(`${REST_BASE}/food/autocomplete/v2`, {
          expression: trimmed,
          max_results: String(limit),
        })) as { suggestions?: { suggestion?: string | string[] } } | null;
        const list = many(body?.suggestions?.suggestion)
          .map((s) => (typeof s === 'string' ? s.trim() : ''))
          .filter(Boolean)
          .slice(0, limit);
        autocompletes.set(key, list);
        return list;
      } catch (err) {
        if (err instanceof MissingScopeError) {
          handleMissingScope('foods.autocomplete.v2');
        }
        return [];
      }
    },
  };
}

export type FatSecretClient = ReturnType<typeof createFatSecretClient>;
