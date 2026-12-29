import type { BarcodeScanItem, FoodResponse } from '@eats/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Sheet } from './Sheet.tsx';
import { Button, ErrorNote } from './ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { native } from '../lib/native.ts';
import { keys } from '../lib/queries.ts';
import {
  detectBarcodeFromFile,
  detectLoop,
  ensureAmbientAudioSession,
  ScanError,
  setTorch,
  startCamera,
  stopCamera,
  supportsTorch,
} from '../lib/scanner.ts';

interface ContinuousHit {
  id: number;
  barcode: string;
  state: 'loading' | 'ok' | 'unknown' | 'error';
  food?: FoodResponse;
  message?: string;
}

let sharedBeepCtx: AudioContext | null = null;
const SOUND_PREF_KEY = 'bt.scanner.sound';
const QUEUE_STORAGE_KEY = 'bt.scanner.queue';
const SAME_CODE_COOLDOWN_MS = 5000;

function loadPersistedQueue(): ContinuousHit[] {
  if (typeof sessionStorage === 'undefined') return [];
  try {
    const raw = sessionStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ContinuousHit[];
    return Array.isArray(parsed)
      ? parsed.filter((h) => h && typeof h.barcode === 'string' && h.state !== 'loading')
      : [];
  } catch {
    return [];
  }
}

function savePersistedQueue(items: ContinuousHit[]): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    const toSave = items.filter((h) => h.state !== 'loading');
    if (toSave.length === 0) sessionStorage.removeItem(QUEUE_STORAGE_KEY);
    else sessionStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(toSave.slice(0, 50)));
  } catch {
    // Ignore storage quota errors.
  }
}

function readSoundPref(): boolean {
  try {
    return window.localStorage.getItem(SOUND_PREF_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Optional soft confirmation tone on a continuous scan hit. Off by default so
 * the scanner never creates an AudioContext unless opted in; when enabled,
 * reuses a single ambient AudioContext instead of claiming/closing one per scan.
 */
function beep() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(35);
    }
    ensureAmbientAudioSession();
    const Ctx = window.AudioContext;
    if (!Ctx) return;
    if (!sharedBeepCtx || sharedBeepCtx.state === 'closed') {
      sharedBeepCtx = new Ctx();
    }
    const ctx = sharedBeepCtx;
    if (ctx.state === 'suspended') void ctx.resume();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.value = 0.06;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.08);
  } catch {
    // Audio feedback is optional.
  }
}

/**
 * Live barcode scanning with flashlight toggle, continuous multi-item mode,
 * still-photo fallback, manual digit entry, and recent scan history.
 */
export function BarcodeScanner({
  onClose,
  onFound,
  hint = 'Hold the barcode inside the frame.',
  allowContinuous = false,
  onContinuousDone,
  showHistory = false,
  onPickHistory,
}: {
  onClose: () => void;
  onFound: (code: string) => void;
  hint?: string;
  /** Offer continuous scan mode for unpacking groceries or building a plate. */
  allowContinuous?: boolean;
  onContinuousDone?: (items: { barcode: string; food: FoodResponse }[]) => void;
  /** Show recent scanned barcodes for one-tap re-logging. */
  showHistory?: boolean;
  onPickHistory?: (item: BarcodeScanItem) => void;
}) {
  const qc = useQueryClient();
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const hitSeq = useRef(0);

  const [error, setError] = useState<string | null>(null);
  const [torchAvailable, setTorchAvailable] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [queue, setQueue] = useState<ContinuousHit[]>(() =>
    allowContinuous ? loadPersistedQueue() : [],
  );
  // Seed hitSeq above any restored queue IDs so new scans never collide with restored items.
  if (hitSeq.current === 0 && queue.length > 0) {
    hitSeq.current = Math.max(...queue.map((h) => h.id));
  }
  const [continuous, setContinuous] = useState(
    () => allowContinuous && loadPersistedQueue().length > 0,
  );
  const [soundOn, setSoundOn] = useState(readSoundPref);
  const [flash, setFlash] = useState(false);
  const [alreadyScannedFlash, setAlreadyScannedFlash] = useState<string | null>(null);
  const recentCodesRef = useRef<Map<string, number>>(new Map());
  const [manualCode, setManualCode] = useState('');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);

  useEffect(() => {
    if (allowContinuous) savePersistedQueue(queue);
  }, [allowContinuous, queue]);

  const history = useQuery({
    queryKey: keys.barcodeScans,
    queryFn: api.barcodeScans,
    enabled: showHistory,
  });

  const handleContinuousHit = useCallback(
    (code: string) => {
      const now = Date.now();
      const last = recentCodesRef.current.get(code);
      if (last !== undefined && now - last < SAME_CODE_COOLDOWN_MS) {
        setAlreadyScannedFlash(code);
        window.setTimeout(
          () => setAlreadyScannedFlash((cur) => (cur === code ? null : cur)),
          1400,
        );
        return;
      }
      recentCodesRef.current.set(code, now);
      if (soundOn) beep();
      setFlash(true);
      window.setTimeout(() => setFlash(false), 260);
      const id = ++hitSeq.current;
      setQueue((prev) => [{ id, barcode: code, state: 'loading' }, ...prev]);
      void api
        .barcode(code)
        .then((res) => {
          void qc.invalidateQueries({ queryKey: keys.barcodeScans });
          if (res.status === 'ok') {
            setQueue((prev) =>
              prev.map((h) => (h.id === id ? { ...h, state: 'ok', food: res.food } : h)),
            );
          } else {
            setQueue((prev) =>
              prev.map((h) =>
                h.id === id
                  ? {
                      ...h,
                      state: 'unknown',
                      message: res.prefill.name
                        ? `${res.prefill.name} (missing nutrients)`
                        : 'Incomplete data',
                    }
                  : h,
              ),
            );
          }
        })
        .catch((err: unknown) => {
          void qc.invalidateQueries({ queryKey: keys.barcodeScans });
          if (err instanceof ApiError && err.status === 404) {
            setQueue((prev) =>
              prev.map((h) =>
                h.id === id ? { ...h, state: 'unknown', message: 'Not in database' } : h,
              ),
            );
          } else {
            setQueue((prev) =>
              prev.map((h) =>
                h.id === id
                  ? {
                      ...h,
                      state: 'error',
                      message: err instanceof ApiError ? err.message : 'Lookup failed',
                    }
                  : h,
              ),
            );
          }
        });
    },
    [qc, soundOn],
  );

  // The iPhone app has a faster scanner of its own, shown over this sheet.
  // Closing it without a code leaves the sheet, to type the digits or use a photo.
  const [nativeRun, setNativeRun] = useState(0);
  const onNativeCode = useRef<(code: string) => void>(() => {});
  onNativeCode.current = (code) => (continuous ? handleContinuousHit(code) : onFound(code));
  useEffect(() => {
    if (!native) return;
    void native.scan({ continuous }, (code) => onNativeCode.current(code)).catch(() => {
      setError("The camera couldn't be started. Type the digits below.");
    });
    // Reopened by the button, not by the continuous switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeRun]);

  // Start the camera once while the sheet is open.
  const [cameraReady, setCameraReady] = useState(false);
  useEffect(() => {
    if (native) return;
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;

    void (async () => {
      try {
        const stream = await startCamera(video);
        if (cancelled) {
          stopCamera(stream);
          return;
        }
        streamRef.current = stream;
        setTorchAvailable(supportsTorch(stream));
        setCameraReady(true);
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof ScanError ? err.message : "The camera couldn't be started.",
          );
        }
      }
    })();

    return () => {
      cancelled = true;
      setCameraReady(false);
      setTorchOn(false);
      stopCamera(streamRef.current);
      streamRef.current = null;
    };
  }, []);

  // Run the detection loop whenever the camera is ready; restarts cleanly when
  // toggling between single-scan and continuous mode without resetting the camera.
  useEffect(() => {
    const video = videoRef.current;
    if (!cameraReady || !video) return;
    return detectLoop(
      video,
      (code) => {
        if (continuous) handleContinuousHit(code);
        else onFound(code);
      },
      {
        continuous,
        onError: (msg) => setError(msg),
      },
    );
  }, [cameraReady, continuous, handleContinuousHit, onFound]);

  const toggleTorch = async () => {
    const next = !torchOn;
    const ok = await setTorch(streamRef.current, next);
    if (ok) setTorchOn(next);
  };

  const cleanedManual = manualCode.replace(/[\s-]/g, '');
  const manualValid = /^\d{6,14}$/.test(cleanedManual);

  const submitManual = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualValid) return;
    if (continuous) {
      handleContinuousHit(cleanedManual);
      setManualCode('');
    } else {
      onFound(cleanedManual);
    }
  };

  const handlePhotoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPhotoError(null);
    setPhotoBusy(true);
    try {
      const code = await detectBarcodeFromFile(file);
      if (!code) {
        setPhotoError(
          "Couldn't read a barcode in that photo. Try a closer shot or type the digits below.",
        );
      } else if (continuous) {
        handleContinuousHit(code);
      } else {
        onFound(code);
      }
    } catch {
      setPhotoError("Couldn't read that photo. Type the barcode digits below instead.");
    } finally {
      setPhotoBusy(false);
    }
  };

  const readyItems = queue.filter(
    (h): h is ContinuousHit & { food: FoodResponse } => h.state === 'ok' && Boolean(h.food),
  );

  return (
    <Sheet title="Scan a barcode" onClose={onClose}>
      <div className="space-y-4">
        {native && (
          <Button className="w-full" onClick={() => setNativeRun((n) => n + 1)}>
            Open the scanner
          </Button>
        )}
        {error ? (
          <ErrorNote>{error}</ErrorNote>
        ) : native ? null : (
          <div className="space-y-2">
            <div className="relative overflow-hidden rounded-xl bg-black">
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                disableRemotePlayback
                className="aspect-[4/3] w-full object-cover"
              />
              <div
                aria-hidden
                className={`pointer-events-none absolute inset-x-8 top-1/2 h-24 -translate-y-1/2 rounded-lg border-2 transition-colors ${
                  flash ? 'border-accent bg-accent/20' : 'border-white/75'
                }`}
              />
              {torchAvailable && (
                <button
                  type="button"
                  onClick={() => void toggleTorch()}
                  aria-pressed={torchOn}
                  aria-label={torchOn ? 'Turn flashlight off' : 'Turn flashlight on'}
                  className={`absolute top-2.5 right-2.5 flex min-h-10 items-center gap-1.5 rounded-full px-3 text-xs font-medium backdrop-blur-sm ${
                    torchOn
                      ? 'bg-accent text-surface'
                      : 'bg-black/60 text-white'
                  }`}
                >
                  <FlashlightIcon className="size-4" />
                  {torchOn ? 'Light on' : 'Light'}
                </button>
              )}
              {continuous && (
                <span className="bg-accent text-surface absolute top-2.5 left-2.5 rounded-full px-2.5 py-1 text-[11px] font-medium">
                  Continuous
                </span>
              )}
            </div>
            <p className="text-faint text-center text-[13px]">
              {continuous
                ? 'Scan items one after another; tap Done when finished.'
                : hint}
            </p>
          </div>
        )}

        {/* Controls: continuous mode toggle + sound toggle + still-photo barcode fallback. */}
        <div className="flex flex-wrap items-center gap-2">
          {allowContinuous && (
            <button
              type="button"
              aria-pressed={continuous}
              onClick={() => setContinuous((v) => !v)}
              className={`min-h-11 flex-1 rounded-xl border px-3 text-[13px] font-medium ${
                continuous
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-line text-muted'
              }`}
            >
              {continuous ? 'Continuous: On' : 'Scan multiple'}
            </button>
          )}
          <button
            type="button"
            aria-pressed={soundOn}
            onClick={() => {
              const next = !soundOn;
              setSoundOn(next);
              try {
                window.localStorage.setItem(SOUND_PREF_KEY, next ? '1' : '0');
              } catch {
                // Ignore storage errors.
              }
            }}
            className={`min-h-11 rounded-xl border px-3 text-[13px] font-medium ${
              soundOn
                ? 'border-accent bg-accent-soft text-accent'
                : 'border-line text-muted'
            }`}
          >
            {soundOn ? 'Beep: On' : 'Beep: Off'}
          </button>
          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => void handlePhotoFile(e)}
          />
          <button
            type="button"
            disabled={photoBusy}
            onClick={() => photoInputRef.current?.click()}
            className="border-line text-muted active:bg-surface min-h-11 flex-1 rounded-xl border px-3 text-[13px] font-medium disabled:opacity-50"
          >
            {photoBusy ? 'Reading photo…' : 'Use barcode photo'}
          </button>
        </div>

        {photoError && <ErrorNote>{photoError}</ErrorNote>}

        {/* Manual barcode digit entry: works even when camera is unavailable. */}
        <form onSubmit={submitManual} className="flex gap-2">
          <input
            value={manualCode}
            onChange={(e) => setManualCode(e.target.value)}
            inputMode="numeric"
            autoComplete="off"
            placeholder="Or type barcode digits…"
            aria-label="Barcode digits"
            className="bg-raised border-line text-ink placeholder:text-faint nums focus:border-accent min-h-11 min-w-0 flex-1 rounded-full border px-4 text-[14px] focus:outline-none"
          />
          <Button type="submit" disabled={!manualValid} className="shrink-0">
            {continuous ? 'Add' : 'Look up'}
          </Button>
        </form>

        {alreadyScannedFlash && (
          <p className="bg-amber-500/15 text-ink rounded-xl px-3 py-1.5 text-center text-[12px] font-medium">
            Already scanned ({alreadyScannedFlash})
          </p>
        )}

        {/* Continuous mode queue. */}
        {continuous && queue.length > 0 && (
          <div className="border-line space-y-2 border-t pt-3">
            <div className="flex items-center justify-between">
              <p className="text-muted text-[13px] font-medium">
                Scanned ({readyItems.length} found)
              </p>
              <button
                type="button"
                onClick={() => setQueue([])}
                className="text-faint text-xs underline underline-offset-4"
              >
                Clear
              </button>
            </div>
            <ul className="divide-line max-h-40 divide-y overflow-y-auto">
              {queue.map((h) => (
                <li
                  key={h.id}
                  className="flex items-center justify-between gap-2 py-2 text-[13px]"
                >
                  <div className="min-w-0 flex-1">
                    {h.state === 'loading' && (
                      <p className="text-faint nums truncate">Looking up {h.barcode}…</p>
                    )}
                    {h.state === 'ok' && h.food && (
                      <>
                        <p className="text-ink truncate font-medium">{h.food.name}</p>
                        <p className="text-faint nums truncate text-[11px]">
                          {h.food.brand ? `${h.food.brand} · ` : ''}
                          {h.barcode}
                        </p>
                      </>
                    )}
                    {(h.state === 'unknown' || h.state === 'error') && (
                      <div className="flex items-center gap-2">
                        <span className="text-muted truncate">
                          {h.message} ({h.barcode})
                        </span>
                        {h.state === 'unknown' && (
                          <button
                            type="button"
                            onClick={() => onFound(h.barcode)}
                            className="text-accent shrink-0 text-xs font-medium underline underline-offset-4"
                          >
                            Add food
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-label="Remove scanned item"
                    onClick={() => setQueue((prev) => prev.filter((x) => x.id !== h.id))}
                    className="text-faint active:text-danger grid size-9 shrink-0 place-items-center"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
            {readyItems.length > 0 && onContinuousDone && (
              <Button
                className="w-full"
                onClick={() => {
                  const usedIds = new Set(readyItems.map((h) => h.id));
                  setQueue((prev) => prev.filter((h) => !usedIds.has(h.id)));
                  onContinuousDone(
                    readyItems.map((h) => ({ barcode: h.barcode, food: h.food })),
                  );
                }}
              >
                Use {readyItems.length}{' '}
                {readyItems.length === 1 ? 'item' : 'items'}
              </Button>
            )}
          </div>
        )}

        {/* Recent scan history for one-tap re-logging. */}
        {showHistory && !continuous && (history.data?.length ?? 0) > 0 && (
          <div className="border-line space-y-1.5 border-t pt-3">
            <p className="text-muted text-[13px] font-medium">Recent scans</p>
            <ul className="divide-line max-h-44 divide-y overflow-y-auto">
              {(history.data ?? []).slice(0, 10).map((item) => (
                <li key={item.barcode}>
                  <button
                    type="button"
                    onClick={() => {
                      if (onPickHistory) onPickHistory(item);
                      else onFound(item.barcode);
                    }}
                    className="active:bg-surface flex min-h-11 w-full items-center justify-between gap-3 py-2 text-left"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="text-ink block truncate text-[13px]">
                        {item.food ? item.food.name : `Unknown barcode`}
                      </span>
                      <span className="text-faint nums block truncate text-[11px]">
                        {item.food?.brand ? `${item.food.brand} · ` : ''}
                        {item.barcode}
                      </span>
                    </span>
                    <span className="text-accent shrink-0 text-xs">
                      {item.food ? 'Log' : 'Add'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Sheet>
  );
}

function FlashlightIcon({ className }: { className: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" />
    </svg>
  );
}
