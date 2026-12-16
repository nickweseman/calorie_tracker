import {
  kgToLb,
  lbToKg,
  round,
  toDateKey,
  type HealthExportDayResponse,
  type HealthExportResponse,
  type HealthImportBody,
  type HealthImportResponse,
  type HealthImportWeightItem,
  type HealthMetricEntryResponse,
  type HealthMetricType,
  type HistoryImportBody,
  type HistoryImportResponse,
  type Origin,
} from '@eats/shared';
import { and, asc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { healthMetrics, weights } from '../db/schema.ts';
import { daySummariesWithDefaults } from './planning.ts';
import { pickCanonicalWeights } from './weights.ts';

/**
 * Two-way Apple Health sync (via iOS Shortcuts / REST API) and one-time
 * weight-history importer for VeSync CSV and Apple Health XML exports.
 *
 * Rules:
 * - Outbound export excludes rows whose origin is 'apple_health' so Body Tracker
 *   never echoes Apple Health's own weigh-ins back as new samples.
 * - Inbound import skips samples whose sourceName is Body Tracker (loop guard).
 * - On date conflicts, existing Body Tracker / Bluetooth scale weigh-ins always
 *   win and are never overwritten by imported Apple Health or VeSync data.
 */

const DEFAULT_METRIC_UNITS: Record<HealthMetricType, string> = {
  steps: 'count',
  active_kcal: 'kcal',
  sleep_min: 'min',
  resting_hr: 'bpm',
  workout: 'min',
};

export function isOwnHealthSource(sourceName: string | null | undefined): boolean {
  if (!sourceName) return false;
  const norm = sourceName.toLowerCase().replace(/\s+/g, '');
  return norm.includes('bodytracker');
}

/**
 * Parse ISO timestamps, Apple Health timestamps ("2025-11-04 07:30:12 -0600"),
 * or VeSync timestamps ("2025-11-04 07:30:12", "11/04/2025 7:30 AM").
 */
export function parseHealthTimestamp(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;

  // Apple Health format: "YYYY-MM-DD HH:MM:SS -0600" -> ISO "YYYY-MM-DDTHH:MM:SS-06:00"
  const ahMatch = s.match(
    /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?\s*([+-]\d{2}):?(\d{2})$/,
  );
  if (ahMatch) {
    const iso = `${ahMatch[1]}T${ahMatch[2]}${ahMatch[3]}:${ahMatch[4]}`;
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime())) return d;
  }

  // Plain local datetime "YYYY-MM-DD HH:MM(:SS)?"
  const localMatch = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/);
  if (localMatch) {
    const d = new Date(`${localMatch[1]}T${localMatch[2]}:${localMatch[3] ?? '00'}`);
    if (!Number.isNaN(d.getTime())) return d;
  }

  // Date-only "YYYY-MM-DD" -> noon local so timezone shifts never move the day
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T12:00:00`);
    if (!Number.isNaN(d.getTime())) return d;
  }

  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Build the outbound Apple Health JSON payload for a date range (default today).
 * Designed for iOS Shortcuts ("Get Contents of URL" -> "Log Health Sample").
 */
export async function buildHealthExport(
  db: Database,
  userId: string,
  from: string,
  to: string,
): Promise<HealthExportResponse> {
  const [summaries, weightRows] = await Promise.all([
    daySummariesWithDefaults(db, userId, from, to),
    db
      .select()
      .from(weights)
      .where(
        and(
          eq(weights.userId, userId),
          gte(weights.measuredOn, from),
          lte(weights.measuredOn, to),
        ),
      )
      .orderBy(asc(weights.measuredOn)),
  ]);

  // Pick literal lowest-of-day canonical across ALL origins first, then omit
  // days whose canonical weight originated from Apple Health or VeSync so we
  // never echo imported weights back or export a higher non-canonical reading.
  const canonicalExportable = pickCanonicalWeights(weightRows).filter(
    (w) => w.origin !== 'apple_health' && w.origin !== 'vesync',
  );
  const weightByDate = new Map(canonicalExportable.map((w) => [w.measuredOn, w]));

  const days: HealthExportDayResponse[] = summaries.map((s) => {
    const hasNutrition = s.kcal !== null;
    const w = weightByDate.get(s.date);
    return {
      date: s.date,
      externalId: `bodytracker:nutrition:${s.date}`,
      hasNutrition,
      nutrition: hasNutrition
        ? {
            kcal: round(s.kcal!, 0),
            fatG: round(s.fatG ?? 0, 1),
            carbsG: round(s.carbsG ?? 0, 1),
            netCarbsG: round(s.netCarbsG ?? 0, 1),
            proteinG: round(s.proteinG ?? 0, 1),
            fiberG: s.fiberG !== null ? round(s.fiberG, 1) : null,
            sugarsG: s.sugarsG !== null ? round(s.sugarsG, 1) : null,
            sodiumMg: s.sodiumMg !== null ? round(s.sodiumMg, 0) : null,
            cholesterolMg: s.cholesterolMg !== null ? round(s.cholesterolMg, 0) : null,
            potassiumMg: s.potassiumMg !== null ? round(s.potassiumMg, 0) : null,
            calciumMg: s.calciumMg !== null ? round(s.calciumMg, 0) : null,
            ironMg: s.ironMg !== null ? round(s.ironMg, 2) : null,
            vitaminDMcg: s.vitaminDMcg !== null ? round(s.vitaminDMcg, 2) : null,
          }
        : null,
      weight: w
        ? {
            measuredOn: w.measuredOn,
            measuredAt: w.measuredAt.toISOString(),
            weightLb: round(kgToLb(w.weightKg), 1),
            weightKg: round(w.weightKg, 3),
            bodyFatPct: w.bodyFatPct !== null ? round(w.bodyFatPct, 1) : null,
            origin: w.origin,
            externalId: `bodytracker:weight:${w.measuredOn}`,
          }
        : null,
    };
  });

  return {
    from,
    to,
    sourceName: 'Body Tracker',
    days,
  };
}

/**
 * Ingest inbound Apple Health weights and activity/recovery metrics.
 * Deduplicates by externalId and date; existing scale/web weigh-ins always win.
 */
export async function importHealthData(
  db: Database,
  userId: string,
  body: HealthImportBody,
  origin: Origin = 'apple_health',
): Promise<HealthImportResponse> {
  const weightStats = {
    imported: 0,
    skippedDuplicates: 0,
    skippedConflicts: 0,
    skippedOwnOrigin: 0,
  };
  const metricStats = {
    imported: 0,
    updated: 0,
    skippedOwnOrigin: 0,
  };

  if (body.weights && body.weights.length > 0) {
    const res = await upsertImportedWeights(db, userId, body.weights, origin, false);
    Object.assign(weightStats, res);
  }

  if (body.metrics && body.metrics.length > 0) {
    // Deduplicate inbound metrics by (type, dedupeKey) and batch-upsert in chunks of 200.
    const staged = new Map<
      string,
      {
        metricType: (typeof body.metrics)[number]['type'];
        measuredOn: string;
        measuredAt: Date;
        value: number;
        unit: string;
        dedupeKey: string;
        externalId: string | null;
        sourceName: string | null;
        metadata: Record<string, unknown> | null;
      }
    >();
    for (const item of body.metrics) {
      if (isOwnHealthSource(item.sourceName)) {
        metricStats.skippedOwnOrigin++;
        continue;
      }
      const measuredAt = parseHealthTimestamp(item.measuredAt) ?? new Date();
      const measuredOn = item.date ?? toDateKey(measuredAt);
      const unit = item.unit?.trim() || DEFAULT_METRIC_UNITS[item.type];
      const dedupeKey =
        item.externalId?.trim() ||
        (item.type === 'workout'
          ? `workout:${measuredAt.toISOString()}`
          : `${item.type}:${measuredOn}`);
      staged.set(`${item.type}\0${dedupeKey}`, {
        metricType: item.type,
        measuredOn,
        measuredAt,
        value: round(item.value, 2),
        unit,
        dedupeKey,
        externalId: item.externalId?.trim() || null,
        sourceName: item.sourceName?.trim() || null,
        metadata: item.metadata ?? null,
      });
    }

    const itemsToUpsert = [...staged.values()];
    if (itemsToUpsert.length > 0) {
      const dedupeKeys = [...new Set(itemsToUpsert.map((i) => i.dedupeKey))];
      const existingSet = new Set<string>();
      const KEY_CHUNK = 500;
      for (let i = 0; i < dedupeKeys.length; i += KEY_CHUNK) {
        const keySlice = dedupeKeys.slice(i, i + KEY_CHUNK);
        const existingRows = await db
          .select({
            metricType: healthMetrics.metricType,
            dedupeKey: healthMetrics.dedupeKey,
          })
          .from(healthMetrics)
          .where(
            and(
              eq(healthMetrics.userId, userId),
              inArray(healthMetrics.dedupeKey, keySlice),
            ),
          );
        for (const r of existingRows) {
          existingSet.add(`${r.metricType}\0${r.dedupeKey}`);
        }
      }

      for (const item of itemsToUpsert) {
        if (existingSet.has(`${item.metricType}\0${item.dedupeKey}`)) {
          metricStats.updated++;
        } else {
          metricStats.imported++;
        }
      }

      const CHUNK = 200;
      await db.transaction(async (tx) => {
        for (let i = 0; i < itemsToUpsert.length; i += CHUNK) {
          const chunk = itemsToUpsert.slice(i, i + CHUNK);
          await tx
            .insert(healthMetrics)
            .values(chunk.map((item) => ({ userId, ...item, origin })))
            .onConflictDoUpdate({
              target: [
                healthMetrics.userId,
                healthMetrics.metricType,
                healthMetrics.dedupeKey,
              ],
              set: {
                measuredOn: sql`excluded.measured_on`,
                measuredAt: sql`excluded.measured_at`,
                value: sql`excluded.value`,
                unit: sql`excluded.unit`,
                sourceName: sql`excluded.source_name`,
                metadata: sql`excluded.metadata`,
              },
            });
        }
      });
    }
  }

  return {
    ok: true,
    weights: weightStats,
    metrics: metricStats,
  };
}

const IMPORT_ORIGINS = new Set<Origin>(['apple_health', 'vesync']);

async function upsertImportedWeights(
  db: Database,
  userId: string,
  items: readonly HealthImportWeightItem[],
  origin: Origin,
  dryRun: boolean,
): Promise<{
  imported: number;
  skippedDuplicates: number;
  skippedConflicts: number;
  skippedOwnOrigin: number;
}> {
  let imported = 0;
  let skippedDuplicates = 0;
  let skippedConflicts = 0;
  let skippedOwnOrigin = 0;

  // Normalize and collapse multiple samples on the same day (keep latest timestamp per day).
  const byDate = new Map<
    string,
    {
      measuredOn: string;
      measuredAt: Date;
      weightKg: number;
      bodyFatPct: number | null;
      bodyComposition: Record<string, number> | null;
      externalId: string | null;
    }
  >();

  for (const item of items) {
    if (isOwnHealthSource(item.sourceName)) {
      skippedOwnOrigin++;
      continue;
    }
    const measuredAt = parseHealthTimestamp(item.measuredAt) ?? new Date();
    const measuredOn = item.measuredOn ?? toDateKey(measuredAt);
    const weightKg =
      item.weightKg !== undefined
        ? round(item.weightKg, 3)
        : round(lbToKg(item.weightLb!), 3);
    if (weightKg < 20 || weightKg > 400) continue;

    const comp: Record<string, number> = { ...(item.bodyComposition ?? {}) };
    if (item.bmi !== undefined && item.bmi !== null) {
      comp.bmi = round(item.bmi, 1);
    }

    // Keep the earliest sample per day (morning weigh-in convention).
    const prev = byDate.get(measuredOn);
    if (!prev || measuredAt.getTime() <= prev.measuredAt.getTime()) {
      byDate.set(measuredOn, {
        measuredOn,
        measuredAt,
        weightKg,
        bodyFatPct:
          item.bodyFatPct !== undefined && item.bodyFatPct !== null
            ? round(item.bodyFatPct, 1)
            : prev?.bodyFatPct ?? null,
        bodyComposition:
          Object.keys(comp).length > 0
            ? { ...(prev?.bodyComposition ?? {}), ...comp }
            : prev?.bodyComposition ?? null,
        externalId: item.externalId?.trim() || `${origin}:${measuredAt.toISOString()}`,
      });
    }
  }

  const dates = [...byDate.keys()];
  if (dates.length === 0) {
    return { imported, skippedDuplicates, skippedConflicts, skippedOwnOrigin };
  }

  const existingRows = await db
    .select()
    .from(weights)
    .where(and(eq(weights.userId, userId), inArray(weights.measuredOn, dates)));
  const existingByDate = new Map<string, (typeof existingRows)[number][]>();
  for (const r of existingRows) {
    const list = existingByDate.get(r.measuredOn);
    if (list) list.push(r);
    else existingByDate.set(r.measuredOn, [r]);
  }

  const existingExternalIds = new Set(
    existingRows.map((r) => r.externalId).filter((id): id is string => Boolean(id)),
  );

  const toInsert: (typeof weights.$inferInsert)[] = [];
  for (const candidate of byDate.values()) {
    if (candidate.externalId && existingExternalIds.has(candidate.externalId)) {
      skippedDuplicates++;
      continue;
    }

    const dayExisting = existingByDate.get(candidate.measuredOn) ?? [];
    if (dayExisting.some((r) => !IMPORT_ORIGINS.has(r.origin))) {
      // Existing scale/web/assistant weigh-in wins on conflict.
      skippedConflicts++;
      continue;
    }
    if (
      dayExisting.some(
        (r) =>
          Math.abs(r.weightKg - candidate.weightKg) <= 0.05 ||
          Math.abs(r.measuredAt.getTime() - candidate.measuredAt.getTime()) <= 5 * 60 * 1000,
      )
    ) {
      skippedDuplicates++;
      continue;
    }

    toInsert.push({
      userId,
      measuredOn: candidate.measuredOn,
      measuredAt: candidate.measuredAt,
      weightKg: candidate.weightKg,
      origin,
      stable: true,
      bodyFatPct: candidate.bodyFatPct,
      bodyComposition: candidate.bodyComposition,
      externalId: candidate.externalId,
    });
    if (candidate.externalId) existingExternalIds.add(candidate.externalId);
    imported++;
  }

  if (!dryRun && toInsert.length > 0) {
    const CHUNK = 200;
    await db.transaction(async (tx) => {
      for (let i = 0; i < toInsert.length; i += CHUNK) {
        await tx.insert(weights).values(toInsert.slice(i, i + CHUNK));
      }
    });
  }

  return { imported, skippedDuplicates, skippedConflicts, skippedOwnOrigin };
}

/** Query synced Apple Health activity/recovery metrics for a date range. */
export async function getHealthMetrics(
  db: Database,
  userId: string,
  from: string,
  to: string,
): Promise<HealthMetricEntryResponse[]> {
  const rows = await db
    .select()
    .from(healthMetrics)
    .where(
      and(
        eq(healthMetrics.userId, userId),
        gte(healthMetrics.measuredOn, from),
        lte(healthMetrics.measuredOn, to),
      ),
    )
    .orderBy(asc(healthMetrics.measuredOn), asc(healthMetrics.measuredAt));

  return rows.map((r) => ({
    id: r.id,
    type: r.metricType,
    measuredOn: r.measuredOn,
    measuredAt: r.measuredAt.toISOString(),
    value: round(r.value, 2),
    unit: r.unit,
    sourceName: r.sourceName,
    origin: r.origin,
    metadata: r.metadata ?? null,
  }));
}

/* ----------------------------------------------------- History parsers --- */

/** Split a single CSV line handling double-quoted fields. */
function splitCsvLine(line: string, delimiter = ','): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseNumberCell(raw: string | undefined): { value: number; unit: string } | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s || s === '-' || s === '--' || s.toLowerCase() === 'n/a') return null;
  const m = s.match(/^([+-]?\d+(?:\.\d+)?)\s*([a-zA-Z%/]*)$/);
  if (!m) return null;
  const value = Number(m[1]);
  if (!Number.isFinite(value)) return null;
  return { value, unit: (m[2] ?? '').toLowerCase() };
}

/**
 * Parse a VeSync "History -> Download Data" CSV export into weight +
 * body-composition items.
 */
export function parseVesyncCsv(csvText: string): {
  items: HealthImportWeightItem[];
  warnings: string[];
} {
  const cleaned = csvText.replace(/^\uFEFF/, '');
  const lines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    return { items: [], warnings: ['CSV has no data rows.'] };
  }

  const delimiter = lines[0]!.includes('\t') && !lines[0]!.includes(',') ? '\t' : ',';
  const headers = splitCsvLine(lines[0]!, delimiter).map((h) => h.toLowerCase());

  const findCol = (patterns: RegExp[]): number =>
    headers.findIndex((h) => patterns.some((p) => p.test(h)));

  const dateCol = findCol([/time/, /date/, /measured/, /created/]);
  const weightCol = findCol([/^weight/, /\bweight\b/]);
  if (dateCol === -1 || weightCol === -1) {
    return {
      items: [],
      warnings: [
        'Could not find Date/Time and Weight columns in this CSV. Expected a VeSync History export.',
      ],
    };
  }

  const weightHeader = headers[weightCol]!;
  const headerIsKg = /\bkg\b/.test(weightHeader);
  const headerIsLb = /\blb/.test(weightHeader);

  const bodyFatCol = findCol([/body\s*fat/, /^fat\s*\(%\)/]);
  const bmiCol = findCol([/\bbmi\b/]);
  const compCols: { key: string; idx: number }[] = [
    { key: 'muscleMass', idx: findCol([/muscle\s*mass/]) },
    { key: 'bodyWaterPct', idx: findCol([/body\s*water/, /\bwater\b/]) },
    { key: 'boneMass', idx: findCol([/bone\s*mass/]) },
    { key: 'visceralFat', idx: findCol([/visceral\s*fat/]) },
    { key: 'bmr', idx: findCol([/\bbmr\b/]) },
    { key: 'metabolicAge', idx: findCol([/metabolic\s*age/]) },
    { key: 'skeletalMusclePct', idx: findCol([/skeletal\s*muscle/]) },
    { key: 'fatFreeWeight', idx: findCol([/fat[-\s]*free/]) },
    { key: 'subcutaneousFatPct', idx: findCol([/subcutaneous/]) },
    { key: 'proteinPct', idx: findCol([/\bprotein\b/]) },
  ].filter((c) => c.idx !== -1);

  const items: HealthImportWeightItem[] = [];
  const warnings: string[] = [];
  let badRows = 0;

  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]!, delimiter);
    const ts = parseHealthTimestamp(cells[dateCol]);
    const w = parseNumberCell(cells[weightCol]);
    if (!ts || !w || w.value <= 0) {
      badRows++;
      continue;
    }

    const isKg =
      w.unit === 'kg' || (w.unit === '' && headerIsKg && !headerIsLb);
    const weightKg = isKg ? w.value : lbToKg(w.value);
    if (weightKg < 20 || weightKg > 400) {
      badRows++;
      continue;
    }

    const bf = bodyFatCol !== -1 ? parseNumberCell(cells[bodyFatCol]) : null;
    const bmi = bmiCol !== -1 ? parseNumberCell(cells[bmiCol]) : null;
    const comp: Record<string, number> = {};
    for (const c of compCols) {
      const parsed = parseNumberCell(cells[c.idx]);
      if (parsed) comp[c.key] = round(parsed.value, 2);
    }

    items.push({
      weightKg: round(weightKg, 3),
      measuredAt: ts.toISOString(),
      measuredOn: toDateKey(ts),
      bodyFatPct: bf && bf.value >= 1 && bf.value <= 80 ? round(bf.value, 1) : null,
      bmi: bmi && bmi.value >= 5 && bmi.value <= 100 ? round(bmi.value, 1) : null,
      bodyComposition: Object.keys(comp).length > 0 ? comp : null,
      externalId: `vesync:${ts.toISOString()}`,
      sourceName: 'VeSync',
    });
  }

  if (badRows > 0) {
    warnings.push(`Skipped ${badRows} unreadable or out-of-range row${badRows === 1 ? '' : 's'}.`);
  }
  return { items, warnings };
}

/**
 * Parse Apple Health `export.xml` (or pre-filtered `<Record .../>` lines) for
 * BodyMass, BodyFatPercentage, and BodyMassIndex samples.
 */
export function parseAppleHealthXml(xmlText: string): {
  items: HealthImportWeightItem[];
  warnings: string[];
} {
  const recordRe = /<Record\b([^>]+?)\/?>/g;
  const attrRe = /([a-zA-Z0-9_:-]+)="([^"]*)"/g;

  const weightRecords: {
    ts: Date;
    dateKey: string;
    weightKg: number;
    sourceName: string;
  }[] = [];
  const bodyFatRecords: { ts: Date; dateKey: string; pct: number }[] = [];
  const bmiRecords: { ts: Date; dateKey: string; bmi: number }[] = [];

  let match: RegExpExecArray | null;
  while ((match = recordRe.exec(xmlText)) !== null) {
    const attrs: Record<string, string> = {};
    let am: RegExpExecArray | null;
    attrRe.lastIndex = 0;
    while ((am = attrRe.exec(match[1]!)) !== null) {
      attrs[am[1]!] = am[2]!;
    }

    const type = attrs.type;
    if (
      type !== 'HKQuantityTypeIdentifierBodyMass' &&
      type !== 'HKQuantityTypeIdentifierBodyFatPercentage' &&
      type !== 'HKQuantityTypeIdentifierBodyMassIndex'
    ) {
      continue;
    }

    const sourceName = attrs.sourceName ?? 'Apple Health';
    if (isOwnHealthSource(sourceName)) continue;

    const ts = parseHealthTimestamp(attrs.startDate ?? attrs.creationDate);
    const val = Number(attrs.value);
    if (!ts || !Number.isFinite(val) || val <= 0) continue;
    const dateKey = toDateKey(ts);

    if (type === 'HKQuantityTypeIdentifierBodyMass') {
      const unit = (attrs.unit ?? 'lb').toLowerCase();
      const weightKg = unit === 'kg' ? val : lbToKg(val);
      if (weightKg >= 20 && weightKg <= 400) {
        weightRecords.push({ ts, dateKey, weightKg: round(weightKg, 3), sourceName });
      }
    } else if (type === 'HKQuantityTypeIdentifierBodyFatPercentage') {
      // Apple Health stores body fat percentage as a fraction (0.185 = 18.5%).
      const pct = val <= 1 ? val * 100 : val;
      if (pct >= 1 && pct <= 80) {
        bodyFatRecords.push({ ts, dateKey, pct: round(pct, 1) });
      }
    } else if (type === 'HKQuantityTypeIdentifierBodyMassIndex') {
      if (val >= 5 && val <= 100) {
        bmiRecords.push({ ts, dateKey, bmi: round(val, 1) });
      }
    }
  }

  // Attach matching same-day body fat % and BMI to each weight record.
  const bfByDate = new Map<string, { ts: Date; pct: number }[]>();
  for (const bf of bodyFatRecords) {
    const list = bfByDate.get(bf.dateKey) ?? [];
    list.push(bf);
    bfByDate.set(bf.dateKey, list);
  }
  const bmiByDate = new Map<string, { ts: Date; bmi: number }[]>();
  for (const b of bmiRecords) {
    const list = bmiByDate.get(b.dateKey) ?? [];
    list.push(b);
    bmiByDate.set(b.dateKey, list);
  }

  const pickClosest = <T extends { ts: Date }>(list: T[] | undefined, target: Date): T | null => {
    if (!list || list.length === 0) return null;
    let best = list[0]!;
    let bestDiff = Math.abs(best.ts.getTime() - target.getTime());
    for (let i = 1; i < list.length; i++) {
      const diff = Math.abs(list[i]!.ts.getTime() - target.getTime());
      if (diff < bestDiff) {
        best = list[i]!;
        bestDiff = diff;
      }
    }
    return best;
  };

  const items: HealthImportWeightItem[] = weightRecords.map((w) => {
    const bf = pickClosest(bfByDate.get(w.dateKey), w.ts);
    const bmi = pickClosest(bmiByDate.get(w.dateKey), w.ts);
    return {
      weightKg: w.weightKg,
      measuredAt: w.ts.toISOString(),
      measuredOn: w.dateKey,
      bodyFatPct: bf?.pct ?? null,
      bmi: bmi?.bmi ?? null,
      externalId: `apple_health:${w.ts.toISOString()}`,
      sourceName: w.sourceName,
    };
  });

  const warnings: string[] = [];
  if (items.length === 0) {
    warnings.push('No BodyMass records found in this Apple Health XML.');
  }
  return { items, warnings };
}

/**
 * One-time importer for VeSync CSV or Apple Health XML weight history.
 * Supports `dryRun: true` to preview counts before writing.
 */
export async function importWeightHistory(
  db: Database,
  userId: string,
  body: HistoryImportBody,
): Promise<HistoryImportResponse> {
  const trimmed = body.content.trim();
  const format: 'vesync_csv' | 'apple_health_xml' =
    body.format === 'auto'
      ? trimmed.startsWith('<') || trimmed.includes('<Record')
        ? 'apple_health_xml'
        : 'vesync_csv'
      : body.format;

  const parsed =
    format === 'apple_health_xml'
      ? parseAppleHealthXml(body.content)
      : parseVesyncCsv(body.content);

  const origin: Origin = format === 'apple_health_xml' ? 'apple_health' : 'vesync';
  const result = await upsertImportedWeights(db, userId, parsed.items, origin, body.dryRun);

  const dates = parsed.items
    .map((i) => i.measuredOn)
    .filter((d): d is string => Boolean(d))
    .sort();

  return {
    dryRun: body.dryRun,
    format,
    totalParsed: parsed.items.length,
    imported: result.imported,
    skippedDuplicates: result.skippedDuplicates,
    skippedConflicts: result.skippedConflicts,
    skippedOwnOrigin: result.skippedOwnOrigin,
    earliestDate: dates[0] ?? null,
    latestDate: dates[dates.length - 1] ?? null,
    warnings: parsed.warnings,
  };
}
