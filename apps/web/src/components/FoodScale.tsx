import { round } from '@eats/shared';
import { useEffect, useRef, useState } from 'react';
import { useFoodScale } from '../lib/foodScale.ts';
import { ErrorNote } from './ui.tsx';

export function ScaleIcon({ className = 'size-5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M5 7h14M12 7V4M7 10h10a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-4a3 3 0 0 1 3-3z" />
      <circle cx="12" cy="15" r="2.2" />
      <path d="M12 15l1.3-1.3" />
    </svg>
  );
}

/**
 * Compact header button for the Add screen. Hidden when Web Bluetooth is not
 * supported (e.g. Safari/Edge iOS PWA) so non-Bluefy browsers stay uncluttered.
 */
export function FoodScaleHeaderButton() {
  const scale = useFoodScale();
  if (!scale.supported) return null;

  if (scale.status === 'connected') {
    const label =
      scale.reading && scale.reading.grams !== null
        ? `${round(scale.reading.grams, 1)} g`
        : scale.reading
          ? `${round(scale.reading.value, 1)} ${scale.reading.unit}`
          : 'Scale';
    const settled = scale.reading?.settled ?? false;
    return (
      <button
        type="button"
        onClick={() => scale.disconnect()}
        aria-label={`Food scale connected (${label}). Tap to disconnect.`}
        className="border-accent/40 bg-accent-soft text-accent inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium"
      >
        <span
          aria-hidden
          className={`size-2 rounded-full ${
            settled ? 'bg-accent' : 'bg-accent/60 animate-pulse'
          }`}
        />
        <span className="nums">{label}</span>
      </button>
    );
  }

  if (scale.status === 'connecting') {
    return (
      <span className="text-accent inline-flex min-h-9 shrink-0 items-center gap-1.5 px-2 text-[12px] font-medium">
        <span aria-hidden className="bg-accent size-2 animate-pulse rounded-full" />
        Scale…
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={() => void scale.connect({ preferReconnect: scale.canReconnect })}
      aria-label="Connect food scale"
      className="text-faint active:text-accent inline-flex size-11 shrink-0 items-center justify-center"
    >
      <ScaleIcon className="relative top-px size-5" />
    </button>
  );
}

/**
 * Live food-scale bar shown inside gram-entry sheets (QuantitySheet, EntrySheet)
 * when Web Bluetooth is available. Hidden in browsers without Web Bluetooth.
 *
 * When `synced` is true, positive scale readings automatically fill the Amount
 * field as they arrive (and removing food / returning to 0 g keeps the last
 * weighed value intact). Manual edits pause sync until the user taps "Use scale".
 */
export function FoodScalePanel({
  synced,
  onResumeSync,
  onUseGrams,
}: {
  synced: boolean;
  onResumeSync: () => void;
  onUseGrams: (grams: number) => void;
}) {
  const scale = useFoodScale();
  const onUseGramsRef = useRef(onUseGrams);
  onUseGramsRef.current = onUseGrams;

  const reading = scale.reading;
  const usableGrams =
    scale.status === 'connected' &&
    reading !== null &&
    reading.grams !== null &&
    reading.grams > 0
      ? round(reading.grams, 1)
      : null;
  const autoFillGrams = scale.status === 'connected' ? scale.stableGrams : null;

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (scale.status !== 'connected' || scale.updatedAt === null) return;
    const id = setInterval(() => setNow(Date.now()), 2000);
    return () => clearInterval(id);
  }, [scale.status, scale.updatedAt]);

  const ageSec =
    scale.updatedAt !== null ? Math.max(0, Math.floor((now - scale.updatedAt) / 1000)) : null;

  useEffect(() => {
    if (!synced || autoFillGrams === null) return;
    onUseGramsRef.current(autoFillGrams);
  }, [synced, autoFillGrams]);

  if (!scale.supported) return null;

  if (scale.status === 'connecting') {
    return (
      <div className="bg-surface text-muted flex items-center gap-2 rounded-xl px-3 py-2.5 text-[13px]">
        <span aria-hidden className="bg-accent size-2 animate-pulse rounded-full" />
        <span>Connecting to food scale…</span>
      </div>
    );
  }

  if (scale.status === 'disconnected') {
    return (
      <div className="space-y-2">
        <div className="bg-surface flex items-center justify-between gap-2 rounded-xl px-3 py-2">
          <span className="text-muted flex items-center gap-2 text-[13px]">
            <ScaleIcon className="text-faint size-4 shrink-0" />
            <span>Food scale</span>
          </span>
          <button
            type="button"
            onClick={() => {
              onResumeSync();
              void scale.connect({ preferReconnect: scale.canReconnect });
            }}
            className="text-accent min-h-9 shrink-0 px-2 text-[13px] font-medium underline underline-offset-4"
          >
            {scale.canReconnect ? 'Reconnect scale' : 'Connect scale'}
          </button>
        </div>
        {scale.error && <ErrorNote>{scale.error}</ErrorNote>}
      </div>
    );
  }

  return (
    <div className="bg-surface border-accent/30 flex items-center justify-between gap-2 rounded-xl border px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span
            aria-hidden
            className={`size-2 shrink-0 rounded-full ${
              reading?.settled ? 'bg-accent' : 'bg-muted animate-pulse'
            }`}
          />
          {reading === null ? (
            <span className="text-muted text-[13px]">Place food on scale…</span>
          ) : reading.grams !== null ? (
            <span className="flex items-baseline gap-1.5">
              <span className="nums text-ink text-base font-semibold">
                {round(reading.grams, 1)} g
              </span>
              {reading.unitCode !== 0 && (
                <span className="nums text-faint text-[11px]">
                  ({round(reading.value, 1)} {reading.unit})
                </span>
              )}
              <span
                className={`text-[11px] font-medium ${
                  reading.settled ? 'text-accent' : 'text-muted'
                }`}
              >
                {reading.settled ? 'Stable' : 'Settling'}
                {ageSec !== null && ageSec >= 3 ? ` · ${ageSec}s ago` : ''}
              </span>
            </span>
          ) : (
            <span className="text-muted text-[13px]">
              <span className="nums text-ink font-medium">
                {round(reading.value, 1)} {reading.unit}
              </span>{' '}
              · Switch scale to g
            </span>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {synced ? (
          <span className="bg-accent-soft text-accent rounded-full px-2.5 py-1 text-[12px] font-medium">
            Live
          </span>
        ) : (
          <button
            type="button"
            disabled={usableGrams === null}
            onClick={() => {
              onResumeSync();
              if (usableGrams !== null) onUseGrams(usableGrams);
            }}
            className="bg-accent text-surface press min-h-9 rounded-full px-3.5 text-[13px] font-medium disabled:pointer-events-none disabled:opacity-40"
          >
            Use scale
          </button>
        )}
        <button
          type="button"
          onClick={() => scale.disconnect()}
          aria-label="Disconnect food scale"
          className="text-faint active:text-ink grid size-9 place-items-center rounded-full text-base"
        >
          ×
        </button>
      </div>
    </div>
  );
}
