import { useEffect, useRef, useState } from 'react';
import { ensureAmbientAudioSession } from '../lib/scanner.ts';
import { Button, ErrorNote } from './ui.tsx';

/**
 * Rear-camera snap-a-photo modal with square framing guide (Phase 15 WS2):
 *  - Sets ambient audio session so podcasts/music keep playing on iOS
 *  - Square crop guide overlay + "fill the frame, plain background, good light" hints
 *  - Tap-to-focus indicator + optional flashlight toggle
 *  - Graceful fallback to native camera file input if getUserMedia is unavailable
 */
export function PhotoCaptureModal({
  onCapture,
  onClose,
}: {
  onCapture: (dataUrl: string) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fallbackInputRef = useRef<HTMLInputElement>(null);

  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [focusRing, setFocusRing] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function start() {
      try {
        ensureAmbientAudioSession();
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Live camera is unavailable in this browser.');
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 1280 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          video.defaultMuted = true;
          video.muted = true;
          video.volume = 0;
          ensureAmbientAudioSession();
          await video.play();
        }
        const track = stream.getVideoTracks()[0];
        const caps = track?.getCapabilities?.() as { torch?: boolean } | undefined;
        setTorchSupported(Boolean(caps?.torch));
        setReady(true);
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'Could not start camera. You can still use the system camera below.',
          );
        }
      }
    }
    void start();

    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, []);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      // Ignore if device refuses torch
    }
  };

  const handleTapFocus = async (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    setFocusRing({ x, y });
    window.setTimeout(() => setFocusRing(null), 900);

    const track = streamRef.current?.getVideoTracks()[0];
    if (!track?.applyConstraints) return;
    try {
      await track.applyConstraints({
        advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
      });
    } catch {
      // Browser does not support manual focus constraints
    }
  };

  const snap = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    // Capture a centered square matching the framing guide (max 1080px)
    const side = Math.min(vw, vh);
    const sx = (vw - side) / 2;
    const sy = (vh - side) / 2;
    const outSize = Math.min(1080, side);
    const canvas = document.createElement('canvas');
    canvas.width = outSize;
    canvas.height = outSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, sx, sy, side, side, 0, 0, outSize, outSize);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    onCapture(dataUrl);
  };

  const handleFallbackFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        onCapture(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/95 text-white">
      <div className="flex items-center justify-between px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2">
        <button
          type="button"
          onClick={onClose}
          className="min-h-10 rounded-full bg-white/10 px-3.5 text-[13px] font-medium"
        >
          Cancel
        </button>
        <span className="text-[14px] font-semibold">Take food photo</span>
        {torchSupported ? (
          <button
            type="button"
            onClick={() => void toggleTorch()}
            className={`min-h-10 rounded-full px-3.5 text-[13px] font-medium ${
              torchOn ? 'bg-amber-400 text-black' : 'bg-white/10 text-white'
            }`}
          >
            {torchOn ? 'Flash on' : 'Flash'}
          </button>
        ) : (
          <span className="w-16" />
        )}
      </div>

      <div className="flex flex-1 flex-col items-center justify-center px-4">
        {error ? (
          <div className="w-full max-w-sm space-y-4 text-center">
            <ErrorNote>{error}</ErrorNote>
            <input
              ref={fallbackInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={handleFallbackFile}
            />
            <Button
              type="button"
              className="w-full"
              onClick={() => fallbackInputRef.current?.click()}
            >
              Open system camera
            </Button>
          </div>
        ) : (
          <>
            <div
              onClick={(e) => void handleTapFocus(e)}
              className="relative aspect-square w-full max-w-[340px] overflow-hidden rounded-3xl bg-black"
            >
              <video
                ref={videoRef}
                playsInline
                muted
                disableRemotePlayback
                className="size-full object-cover"
              />
              {/* Square framing guide overlay */}
              <div className="pointer-events-none absolute inset-4 rounded-2xl border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]">
                <span className="absolute -top-0.5 -left-0.5 h-5 w-5 rounded-tl-xl border-t-4 border-l-4 border-white" />
                <span className="absolute -top-0.5 -right-0.5 h-5 w-5 rounded-tr-xl border-t-4 border-r-4 border-white" />
                <span className="absolute -bottom-0.5 -left-0.5 h-5 w-5 rounded-bl-xl border-b-4 border-l-4 border-white" />
                <span className="absolute -right-0.5 -bottom-0.5 h-5 w-5 rounded-br-xl border-r-4 border-b-4 border-white" />
              </div>
              {focusRing && (
                <span
                  className="pointer-events-none absolute size-14 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-amber-300 transition-opacity"
                  style={{ left: focusRing.x, top: focusRing.y }}
                />
              )}
            </div>
            <p className="mt-3 text-center text-[13px] text-white/80">
              Fill the frame · plain background · good light
            </p>
            <p className="mt-0.5 text-center text-[11px] text-white/55">
              Tap the frame to focus. You&apos;ll be able to pinch-zoom and crop next.
            </p>
          </>
        )}
      </div>

      {!error && (
        <div className="flex items-center justify-center gap-6 px-4 pt-2 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            disabled={!ready}
            onClick={snap}
            aria-label="Capture photo"
            className="grid size-18 place-items-center rounded-full border-4 border-white bg-white/20 transition-transform active:scale-95 disabled:opacity-40"
          >
            <span className="size-13 rounded-full bg-white" />
          </button>
        </div>
      )}
    </div>
  );
}
