import {
  DETAIL_NUTRIENTS,
  MACRO_NUTRIENTS,
  round,
  type DetailPer100gKey,
  type ExternalCandidate,
  type MacroPer100gKey,
  type Per100g,
} from '@eats/shared';
import {
  ExternalUnavailableError,
  num,
  SEARCH_TTL_MS,
  servingLabel,
  TtlCache,
  type ExternalFood,
} from './external.ts';

/**
 * FatSecret Platform client, Basic tier (https://platform.fatsecret.com).
 *
 * OAuth 2.0 client credentials, scope "basic": the token lasts a day and is
 * kept in memory until a minute before it expires. Two methods, both Basic:
 *   - foods.search: names, brands and a one-line per-serving description.
 *   - food.get.v4: every serving with its nutrients, and for most servings a
 *     metric weight -- which is what turns them into per-100 g values.
 * Premier-only methods (barcode lookup, autocomplete) are not used.
 *
 * Attribution is required on the Basic tier: wherever FatSecret results or
 * foods are shown, the app says "Powered by fatsecret".
 */

const TOKEN_URL = 'https://oauth.fatsecret.com/connect/token';
const API_URL = 'https://platform.fatsecret.com/rest/server.api';

/** Refresh the token this long before FatSecret says it expires. */
const TOKEN_MARGIN_MS = 60_000;

/** FatSecret's "Invalid IP address": the key has an IP allowlist without this PC on it. */
export const FS_ERROR_IP = 21;
/** "Invalid ID": the food_id names no food. */
const FS_ERROR_NO_SUCH_ID = 106;
/** Invalid or expired access token: fetch a new one and try once more. */
const FS_TOKEN_ERRORS = new Set([13, 14]);

/**
 * Where each of our nutrients is in a v4 serving, in the unit FatSecret uses.
 * v4 gives measured amounts, not %DV: checked live 2026-12-13 -- a Big Mac's
 * calcium 120 and iron 4.00 are mg (its label: 10% / 25% DV), Fairlife 2%
 * milk's vitamin_d 5 per cup is mcg (in IU it would be ~100+). So no unit
 * conversion is needed; a field FatSecret leaves out stays unknown (null).
 * There is no sugar-alcohol or allulose field.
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
};

/** Grams in one of a metric_serving_unit: g, ml (taken as g), oz (weight). */
const GRAMS_PER: Record<string, number> = { g: 1, ml: 1, oz: 28.3495 };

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

/**
 * A food.get.v4 `food` as ours.
 *
 * Per 100 g comes from a serving with a metric weight: the default one if
 * FatSecret marks one, else the first, else any other whose values scale to
 * something possible. Every serving with a weight becomes a portion.
 *
 * With no weight on any serving (some restaurant items), the food is stored
 * grams-unknown: the per-100 g columns hold one serving's values and its only
 * serving is a nominal "1 serving" = 100 g (docs/data-model.md). The values
 * are then not checked against per-100 g limits -- a meal can be 1,170 kcal.
 */
export function mapFatSecretFood(raw: unknown): ExternalFood | null {
  if (!raw || typeof raw !== 'object') return null;
  const f = raw as Record<string, unknown>;
  const id = String(f.food_id ?? '').trim();
  const name = typeof f.food_name === 'string' ? f.food_name.trim() : '';
  if (!/^\d+$/.test(id) || !name) return null;
  const brand = typeof f.brand_name === 'string' && f.brand_name.trim() ? f.brand_name.trim() : null;
  const servings = many((f.servings as { serving?: Serving | Serving[] } | undefined)?.serving);
  if (servings.length === 0) return null;

  const isDefault = (s: Serving) => String(s.is_default ?? '') === '1';
  const ordered = [...servings.filter(isDefault), ...servings.filter((s) => !isDefault(s))];

  const base = { source: 'fatsecret' as const, sourceId: id, name, brand, barcode: null };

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

export interface FatSecretClientOptions {
  clientId: string;
  clientSecret: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Where the one "add this PC's IP" warning goes. */
  warn?: (message: string) => void;
}

export function createFatSecretClient(opts: FatSecretClientOptions) {
  const {
    clientId,
    clientSecret,
    timeoutMs = 8000,
    fetchImpl = fetch,
    now = Date.now,
    warn = (m: string) => console.warn(m),
  } = opts;
  const searches = new TtlCache<ExternalCandidate[]>(SEARCH_TTL_MS, 300, now);
  const foods = new TtlCache<ExternalFood | null>(SEARCH_TTL_MS, 300, now);

  let token: { value: string; expiresAt: number } | null = null;
  let pending: Promise<string> | null = null;
  /** Said once, not on every search, until FatSecret answers again. */
  let warnedIp = false;

  async function fetchToken(): Promise<string> {
    let res: Response;
    try {
      res = await fetchImpl(TOKEN_URL, {
        method: 'POST',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        },
        body: 'grant_type=client_credentials&scope=basic',
      });
    } catch (cause) {
      throw new ExternalUnavailableError('FatSecret is not responding.', { cause });
    }
    const body = (await res.json().catch(() => null)) as {
      access_token?: string;
      expires_in?: number;
    } | null;
    if (!res.ok || !body?.access_token) {
      throw new ExternalUnavailableError(`FatSecret refused a token (${res.status}).`);
    }
    const ttl = (num(body.expires_in) ?? 3600) * 1000;
    token = { value: body.access_token, expiresAt: now() + ttl - TOKEN_MARGIN_MS };
    return token.value;
  }

  /** The cached token, or a new one; concurrent callers share one request. */
  async function accessToken(): Promise<string> {
    if (token && now() < token.expiresAt) return token.value;
    pending ??= fetchToken().finally(() => {
      pending = null;
    });
    return pending;
  }

  async function call(params: Record<string, string>, retried = false): Promise<unknown> {
    const url = new URL(API_URL);
    for (const [k, v] of Object.entries({ ...params, format: 'json' })) url.searchParams.set(k, v);
    let res: Response;
    try {
      res = await fetchImpl(url, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { Authorization: `Bearer ${await accessToken()}`, Accept: 'application/json' },
      });
    } catch (cause) {
      if (cause instanceof ExternalUnavailableError) throw cause;
      throw new ExternalUnavailableError('FatSecret is not responding.', { cause });
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) throw new ExternalUnavailableError(`FatSecret returned ${res.status}.`);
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
        throw new ExternalUnavailableError('FatSecret refused this IP address (error 21).');
      }
      // "Invalid ID": no such food. Not an outage.
      if (code === FS_ERROR_NO_SUCH_ID) return null;
      if (code !== undefined && FS_TOKEN_ERRORS.has(code) && !retried) {
        token = null;
        return call(params, true);
      }
      throw new ExternalUnavailableError(
        `FatSecret error ${code ?? '?'}: ${String(error.message ?? 'unknown')}`,
      );
    }
    if (!res.ok) throw new ExternalUnavailableError(`FatSecret returned ${res.status}.`);
    warnedIp = false;
    return body;
  }

  return {
    /** Names, brands and a per-serving line; cached ~10 minutes per query. */
    async search(query: string, limit = 10): Promise<ExternalCandidate[]> {
      const key = `${limit}:${query.trim().toLowerCase()}`;
      return searches.wrap(key, async () => {
        const body = (await call({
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
      });
    },

    /** One food with its servings, mapped; null when FatSecret has no such food. */
    async food(id: string): Promise<ExternalFood | null> {
      if (!/^\d+$/.test(id)) return null;
      return foods.wrap(id, async () => {
        const body = (await call({ method: 'food.get.v4', food_id: id })) as { food?: unknown } | null;
        return mapFatSecretFood(body?.food);
      });
    },
  };
}

export type FatSecretClient = ReturnType<typeof createFatSecretClient>;
