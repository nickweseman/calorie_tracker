import { toDateKey, type LogEntryResponse } from '@eats/shared';
import { useState } from 'react';
import { formatMinutes12h } from '../lib/labels.ts';
import { MACRO_META } from './Macros.tsx';

const OPEN_KEY = 'eats:timeline-open';
const BUCKET_MIN = 30;
const W = 320;
const H = 64;
/** Room under the bars for the hour labels. */
const AXIS = 14;
/** The 2px of surface between stacked segments and between bars. */
const GAP = 2;

const STACK = ['fatG', 'netCarbsG', 'proteinG'] as const;
/** Calories per gram, so each segment is that macro's share of the energy. */
const KCAL_PER_G = { fatG: 9, netCarbsG: 4, proteinG: 4 } as const;

interface Bucket {
  start: number;
  entries: LogEntryResponse[];
  kcal: Record<(typeof STACK)[number], number>;
  total: number;
}

const clock = (minute: number) => formatMinutes12h(minute, false);
const axisClock = (minute: number) => formatMinutes12h(minute, true);

/**
 * When the day's food was eaten, and what it was made of: a bar for every
 * half hour that had anything, its height the calories, split into fat,
 * carbs and protein in the colours the macro row uses. Folded away by default;
 * open or shut is remembered. Tap a bar for what was in it.
 *
 * Only entries eaten on the day itself are drawn. One filled in afterwards
 * carries the time it was logged, which says nothing about when it was
 * eaten, so it is counted and left out.
 */
export function DayTimeline({
  entries,
  date,
}: {
  entries: LogEntryResponse[];
  date: string;
}) {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) === '1';
    } catch {
      return false;
    }
  });
  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(OPEN_KEY, open ? '0' : '1');
    } catch {
      // Remembered for this visit only.
    }
  };
  const [picked, setPicked] = useState<number | null>(null);

  if (entries.length === 0) return null;

  const minuteOf = (e: LogEntryResponse) => {
    const d = new Date(e.eatenAt);
    return toDateKey(d) === date ? d.getHours() * 60 + d.getMinutes() : null;
  };
  const byStart = new Map<number, Bucket>();
  let untimed = 0;
  for (const e of entries) {
    const minute = minuteOf(e);
    if (minute === null) {
      untimed++;
      continue;
    }
    const start = Math.floor(minute / BUCKET_MIN) * BUCKET_MIN;
    const b = byStart.get(start) ?? {
      start,
      entries: [],
      kcal: { fatG: 0, netCarbsG: 0, proteinG: 0 },
      total: 0,
    };
    b.entries.push(e);
    b.kcal.fatG += e.fatG * KCAL_PER_G.fatG;
    b.kcal.netCarbsG += (e.netCarbsG ?? e.carbsG) * KCAL_PER_G.netCarbsG;
    b.kcal.proteinG += e.proteinG * KCAL_PER_G.proteinG;
    b.total = STACK.reduce((sum, k) => sum + b.kcal[k], 0);
    byStart.set(start, b);
  }
  const buckets = [...byStart.values()].sort((a, b) => a.start - b.start);

  // The waking day, widened to whatever was actually eaten outside it.
  const from = Math.min(6 * 60, buckets[0]?.start ?? 6 * 60);
  const to = Math.max(23 * 60, (buckets.at(-1)?.start ?? 0) + BUCKET_MIN);
  const x = (minute: number) => ((minute - from) / (to - from)) * W;
  const barW = x(from + BUCKET_MIN) - GAP;
  const max = Math.max(...buckets.map((b) => b.total), 1);
  const plotH = H - AXIS;
  const ticks: number[] = [];
  for (let t = Math.ceil(from / 180) * 180; t <= to; t += 180) ticks.push(t);
  const shown = buckets.find((b) => b.start === picked) ?? null;

  return (
    <div className="mt-1">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="text-faint -my-1 flex min-h-8 items-center gap-0.5 py-1 text-[10px] opacity-70"
      >
        Over the day
        <svg
          viewBox="0 0 24 24"
          className={`size-2.5 ${open ? 'rotate-180' : ''}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="block w-full overflow-visible"
            role="img"
            aria-label={
              'Calories by half hour: ' +
              buckets
                .map((b) => `${clock(b.start)} ${Math.round(b.total)} kcal`)
                .join(', ')
            }
          >
            <line
              x1={0}
              x2={W}
              y1={plotH + 0.5}
              y2={plotH + 0.5}
              stroke="var(--color-line)"
            />
            {ticks.map((t) => (
              <text
                key={t}
                x={x(t)}
                y={H - 2}
                textAnchor={t === from ? 'start' : t >= to ? 'end' : 'middle'}
                className="figure"
                fontSize={9}
                fill="var(--color-faint)"
              >
                {axisClock(t)}
              </text>
            ))}
            {buckets.map((b) => {
              const bx = x(b.start) + GAP / 2;
              const full = (b.total / max) * (plotH - 2);
              let y = plotH;
              const segments = STACK.filter((k) => b.kcal[k] > 0);
              return (
                <g
                  key={b.start}
                  onPointerEnter={(e) =>
                    e.pointerType === 'mouse' && setPicked(b.start)
                  }
                  onClick={() => setPicked(picked === b.start ? null : b.start)}
                  className="cursor-pointer"
                  opacity={shown && shown !== b ? 0.45 : 1}
                >
                  {/* A hit area taller and wider than the bar: a thumb, not
                      a pixel, has to find it. */}
                  <rect
                    x={bx - 4}
                    y={0}
                    width={barW + 8}
                    height={plotH}
                    fill="transparent"
                  />
                  {segments.map((k, i) => {
                    const h = Math.max(
                      1,
                      (b.kcal[k] / b.total) * full - (i > 0 ? GAP : 0),
                    );
                    y -= h + (i > 0 ? GAP : 0);
                    const top = i === segments.length - 1;
                    return (
                      <rect
                        key={k}
                        x={bx}
                        y={y}
                        width={barW}
                        height={h}
                        rx={top ? Math.min(2, barW / 2) : 0}
                        fill={MACRO_META[k].color}
                      />
                    );
                  })}
                </g>
              );
            })}
          </svg>

          <p className="text-faint mt-1 flex min-h-5 flex-wrap items-center gap-x-3 text-[11px]">
            {shown ? (
              <span className="text-muted min-w-0 truncate">
                <span className="figure">
                  {clock(shown.start)}–{clock(shown.start + BUCKET_MIN)}
                </span>{' '}
                · {shown.entries.map((e) => e.food.name).join(', ')} ·{' '}
                <span className="figure">{Math.round(shown.total)} kcal</span>
              </span>
            ) : (
              <>
                {STACK.map((k) => (
                  <span key={k} className="flex items-center gap-1">
                    <span
                      aria-hidden
                      className="inline-block size-2 rounded-sm"
                      style={{ background: MACRO_META[k].color }}
                    />
                    {MACRO_META[k].label}
                  </span>
                ))}
                {untimed > 0 && <span>{untimed} filled in later, not shown</span>}
              </>
            )}
          </p>
        </div>
      )}
    </div>
  );
}
