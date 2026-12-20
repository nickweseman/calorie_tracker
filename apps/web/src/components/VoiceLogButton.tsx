import { adjustedKcalPer100g, type VoiceParseResponse } from '@eats/shared';
import { useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api.ts';
import { keys } from '../lib/queries.ts';

const VoiceConfirmSheet = lazy(() =>
  import('./VoiceConfirmSheet.tsx').then((m) => ({ default: m.VoiceConfirmSheet })),
);

type VoiceStage = 'idle' | 'recording' | 'transcribing' | 'parsing';

const MIN_HOLD_MS = 300;
/** A press shorter than this is a tap: recording keeps going until the next tap. */
const TAP_MAX_MS = 400;
const MAX_RECORDING_SEC = 60;

function pickAudioMime(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/mp4';
  const candidates = [
    'audio/mp4',
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c)) return c;
  }
  return '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const idx = res.indexOf(',');
      resolve(idx !== -1 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error('Failed to read recorded audio.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * iOS WebKit's AudioSession hint. The barcode scanner and photo capture set it
 * to 'ambient' (so music keeps playing), and it sticks for the life of the page.
 * An 'ambient' session can't record, so getUserMedia({ audio }) then fails until
 * the app is relaunched. Switch to 'play-and-record' while recording and back to
 * 'auto' afterwards.
 */
function setAudioSessionType(type: 'play-and-record' | 'auto'): void {
  try {
    const nav = navigator as Navigator & { audioSession?: { type: string } };
    if (nav.audioSession && nav.audioSession.type !== type) nav.audioSession.type = type;
  } catch {
    // No AudioSession API, or the hint was rejected.
  }
}

/** Errors that a fresh getUserMedia attempt can recover from (stale capture state). */
const RETRYABLE_MIC_ERRORS = new Set([
  'NotReadableError',
  'AbortError',
  'InvalidStateError',
  'TrackStartError',
  'OverconstrainedError',
]);

async function requestMicStream(): Promise<MediaStream> {
  setAudioSessionType('play-and-record');
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') throw err;
    // Second try after a short pause: covers capture that was still being torn
    // down after the app came back from the background.
    if (!RETRYABLE_MIC_ERRORS.has(name) && name !== '') throw err;
    await new Promise((r) => window.setTimeout(r, 350));
    setAudioSessionType('play-and-record');
    return await navigator.mediaDevices.getUserMedia({ audio: true });
  }
}

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Pinned bottom-right hold-to-talk microphone button for the Today screen.
 * Hold to record, release to transcribe & parse in the background, then open
 * the confirmation sheet over Today. Never blocks the rest of the app.
 */
export function VoiceLogButton({
  date,
  onLogged,
}: {
  date: string;
  onLogged: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const [stage, setStage] = useState<VoiceStage>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [parsed, setParsed] = useState<VoiceParseResponse | null>(null);
  const [autoUndo, setAutoUndo] = useState<{
    entryIds: string[];
    label: string;
    date: string;
  } | null>(null);
  const [undoing, setUndoing] = useState(false);
  const undoTimerRef = useRef<number | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const timerRef = useRef<number | null>(null);
  const cancelledRef = useRef(false);
  const holdingRef = useRef(false);
  /** True while getUserMedia is still pending, so a second press can't start twice. */
  const startingRef = useRef(false);
  const pressStartRef = useRef(0);
  /** Tap mode: recording continues after release and the next press stops it. */
  const tapModeRef = useRef(false);
  const ignoreNextUpRef = useRef(false);
  const [tapMode, setTapMode] = useState(false);

  const stopTracks = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setAudioSessionType('auto');
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(
    () => () => {
      stopTracks();
      if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
    },
    [],
  );

  const handleAutoUndo = async () => {
    if (!autoUndo || undoing) return;
    setUndoing(true);
    try {
      await api.voiceUndo(autoUndo.entryIds);
      void qc.invalidateQueries({ queryKey: keys.day(autoUndo.date) });
      void qc.invalidateQueries({ queryKey: ['summary'] });
      void qc.invalidateQueries({ queryKey: ['recent'] });
      setAutoUndo(null);
      flashHint('Undone');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : "Couldn't undo voice log.");
    } finally {
      setUndoing(false);
    }
  };

  const flashHint = (msg: string) => {
    setStatusMsg(msg);
    window.setTimeout(() => {
      setStatusMsg((cur) => (cur === msg ? null : cur));
    }, 2400);
  };

  const processBlob = async (blob: Blob, mimeType: string) => {
    if (blob.size < 400) {
      setStage('idle');
      flashHint('Hold to talk, or tap to start and tap to stop');
      return;
    }
    try {
      setStage('transcribing');
      const audioBase64 = await blobToBase64(blob);
      const tx = await api.voiceTranscribe({
        audioBase64,
        mimeType: mimeType || blob.type || 'audio/mp4',
      });
      setStage('parsing');
      const res = await api.voiceParse({
        transcript: tx.transcript,
        date,
      });

      // High-confidence auto-commit: skip confirmation sheet, log immediately,
      // and show a toast with an Undo button.
      if (res.canAutoCommit && res.items.every((i) => i.food !== null)) {
        const entries = res.items.map((i) => ({
          foodId: i.food!.id,
          grams: i.grams,
          slotId: res.slotId,
          loggedOn: res.date,
          gramsEstimated: true,
        }));
        const created = await api.addEntries({ entries });
        const totalKcal = res.items.reduce(
          (acc, i) => acc + Math.round(adjustedKcalPer100g(i.food!) * (i.grams / 100)),
          0,
        );
        void qc.invalidateQueries({ queryKey: keys.day(res.date) });
        void qc.invalidateQueries({ queryKey: ['summary'] });
        void qc.invalidateQueries({ queryKey: ['recent'] });
        setStage('idle');
        const label = `Logged ${entries.length} ${entries.length === 1 ? 'item' : 'items'} (${totalKcal} kcal)`;
        if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
        setAutoUndo({
          entryIds: created.map((e) => e.id),
          label,
          date: res.date,
        });
        undoTimerRef.current = window.setTimeout(() => {
          setAutoUndo(null);
        }, 8000);
        return;
      }

      setStage('idle');
      setParsed(res);
    } catch (err) {
      setStage('idle');
      const msg =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Couldn't process that voice note.";
      setErrorMsg(msg);
    }
  };

  const startRecording = async () => {
    if (stage !== 'idle' || startingRef.current) return;
    setErrorMsg(null);
    setStatusMsg(null);
    cancelledRef.current = false;
    holdingRef.current = true;

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      holdingRef.current = false;
      setErrorMsg('Voice recording is not supported in this browser.');
      return;
    }

    let stream: MediaStream;
    startingRef.current = true;
    try {
      stream = await requestMicStream();
    } catch (err) {
      startingRef.current = false;
      holdingRef.current = false;
      tapModeRef.current = false;
      setTapMode(false);
      setAudioSessionType('auto');
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setErrorMsg(
          'Microphone permission denied. Enable microphone access for Body Tracker in browser/iOS Settings.',
        );
      } else {
        setErrorMsg(
          `Couldn't access the microphone${name ? ` (${name})` : ''}. Try again.`,
        );
      }
      return;
    }

    startingRef.current = false;
    // Hold released (or tap-mode stop pressed) before the mic was ready.
    if (!holdingRef.current) {
      stream.getTracks().forEach((t) => t.stop());
      setAudioSessionType('auto');
      return;
    }

    streamRef.current = stream;
    chunksRef.current = [];
    const mimeType = pickAudioMime();
    const rec = mimeType
      ? new MediaRecorder(stream, { mimeType })
      : new MediaRecorder(stream);
    recorderRef.current = rec;
    startedAtRef.current = Date.now();
    setElapsedSec(0);
    setStage('recording');

    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunksRef.current.push(ev.data);
    };
    rec.onstop = () => {
      const elapsed = Date.now() - startedAtRef.current;
      const chunks = chunksRef.current;
      const finalMime = rec.mimeType || mimeType || 'audio/mp4';
      stopTracks();
      recorderRef.current = null;
      tapModeRef.current = false;
      setTapMode(false);

      if (cancelledRef.current || elapsed < MIN_HOLD_MS) {
        setStage('idle');
        if (!cancelledRef.current) flashHint('Hold to talk, or tap to start and tap to stop');
        return;
      }
      const blob = new Blob(chunks, { type: finalMime });
      void processBlob(blob, finalMime);
    };

    rec.start();
    timerRef.current = window.setInterval(() => {
      const sec = Math.floor((Date.now() - startedAtRef.current) / 1000);
      setElapsedSec(sec);
      if (sec >= MAX_RECORDING_SEC && recorderRef.current?.state === 'recording') {
        recorderRef.current.stop();
      }
    }, 250);
  };

  const stopRecording = (cancel = false) => {
    holdingRef.current = false;
    cancelledRef.current = cancel;
    if (recorderRef.current && recorderRef.current.state === 'recording') {
      recorderRef.current.stop();
    } else {
      // Mic not ready yet: startRecording discards the stream when it arrives.
      tapModeRef.current = false;
      setTapMode(false);
    }
  };

  /**
   * Hold-to-talk OR tap-to-toggle. A press starts recording; releasing after a
   * long press stops it (hold mode), releasing quickly keeps it going (tap mode)
   * and the next press stops it.
   */
  const handlePressStart = () => {
    if (tapModeRef.current && (stage === 'recording' || startingRef.current)) {
      ignoreNextUpRef.current = true;
      stopRecording(false);
      return;
    }
    ignoreNextUpRef.current = false;
    tapModeRef.current = false;
    setTapMode(false);
    pressStartRef.current = Date.now();
    void startRecording();
  };

  const handlePressEnd = () => {
    if (ignoreNextUpRef.current) {
      ignoreNextUpRef.current = false;
      return;
    }
    if (!holdingRef.current) return; // start failed or already stopped
    if (Date.now() - pressStartRef.current < TAP_MAX_MS) {
      tapModeRef.current = true;
      setTapMode(true);
      return;
    }
    stopRecording(false);
  };

  const busy = stage === 'transcribing' || stage === 'parsing';

  return (
    <>
      {/* Floating error / progress / recording pill above the mic button */}
      <div className="pointer-events-none fixed right-4 bottom-24 z-20 flex flex-col items-end gap-2">
        {errorMsg && (
          <div className="pointer-events-auto border-danger/40 bg-card text-ink flex max-w-xs items-start gap-2 rounded-2xl border px-3 py-2 text-[12px] shadow-lg">
            <span className="flex-1">{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              aria-label="Dismiss voice error"
              className="text-faint shrink-0 px-1"
            >
              ✕
            </button>
          </div>
        )}

        {autoUndo && stage === 'idle' && (
          <div className="pointer-events-auto border-accent/40 bg-card text-ink flex max-w-xs items-center gap-2.5 rounded-2xl border px-3.5 py-2 text-[12px] shadow-lg">
            <span className="flex-1 font-medium">{autoUndo.label}</span>
            <button
              type="button"
              disabled={undoing}
              onClick={() => void handleAutoUndo()}
              className="text-accent shrink-0 font-semibold underline underline-offset-4 disabled:opacity-50"
            >
              {undoing ? 'Undoing…' : 'Undo'}
            </button>
            <button
              type="button"
              onClick={() => setAutoUndo(null)}
              aria-label="Dismiss"
              className="text-faint shrink-0 px-0.5"
            >
              ✕
            </button>
          </div>
        )}

        {statusMsg && !errorMsg && !autoUndo && stage === 'idle' && (
          <div className="bg-card border-line text-muted rounded-full border px-3 py-1.5 text-[12px] shadow-lg">
            {statusMsg}
          </div>
        )}

        {stage === 'recording' && (
          <div className="bg-danger text-surface flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[12px] font-medium shadow-lg">
            <span className="size-2 animate-pulse rounded-full bg-white" />
            <span className="figure">{formatTimer(elapsedSec)}</span>
            <span>{tapMode ? 'Listening… tap to send' : 'Listening… release to send'}</span>
          </div>
        )}

        {busy && (
          <div className="bg-card border-accent/40 text-ink flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[12px] shadow-lg">
            <span className="border-accent size-3 animate-spin rounded-full border-2 border-t-transparent" />
            <span>{stage === 'transcribing' ? 'Transcribing…' : 'Parsing & matching…'}</span>
          </div>
        )}

        {/* Hold-to-talk / tap-to-toggle circular mic FAB */}
        <button
          type="button"
          disabled={busy}
          aria-label={
            stage === 'recording' && tapMode
              ? 'Stop recording and send voice food log'
              : 'Record voice food log: hold to talk, or tap to start and tap again to stop'
          }
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            handlePressStart();
          }}
          onPointerUp={(e) => {
            e.preventDefault();
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
            handlePressEnd();
          }}
          onPointerCancel={() => {
            // Only cancel a hold in progress; a tap-mode recording keeps going.
            if (ignoreNextUpRef.current) {
              ignoreNextUpRef.current = false;
              return;
            }
            if (!tapModeRef.current) stopRecording(true);
          }}
          className={`pointer-events-auto grid size-14 touch-none select-none place-items-center rounded-full shadow-lg transition-transform ${
            stage === 'recording'
              ? 'bg-danger scale-110 text-white ring-4 ring-rose-500/30'
              : busy
                ? 'bg-card border-line text-faint border opacity-70'
                : 'bg-accent text-surface active:scale-95'
          }`}
        >
          <svg
            viewBox="0 0 24 24"
            className="size-6"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <rect x="9" y="2" width="6" height="12" rx="3" />
            <path d="M5 10a7 7 0 0 0 14 0" />
            <path d="M12 19v3" />
            <path d="M8 22h8" />
          </svg>
        </button>
      </div>

      {parsed && (
        <Suspense fallback={null}>
          <VoiceConfirmSheet
            result={parsed}
            onClose={() => setParsed(null)}
            onLogged={(count, totalKcal, slotName) =>
              onLogged(
                `Logged ${count} ${count === 1 ? 'item' : 'items'} (${totalKcal} kcal) to ${slotName}`,
              )
            }
          />
        </Suspense>
      )}
    </>
  );
}
