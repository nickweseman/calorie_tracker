/**
 * Barcode scanning via the ZXing-WASM BarcodeDetector ponyfill (iPhone Safari
 * lacks native BarcodeDetector). The WASM binary is bundled and served locally
 * by Vite rather than fetched from a third-party CDN, so scanning works fast
 * and offline.
 *
 * Also holds the client-side photo helpers: decoding a barcode from a still
 * photo, and resizing/compressing a nutrition-label photo before upload.
 */

import zxingWasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

export type ScanFailure =
  | 'insecure-context'
  | 'permission-denied'
  | 'no-camera'
  | 'unsupported';

export class ScanError extends Error {
  readonly reason: ScanFailure;

  constructor(reason: ScanFailure, message: string) {
    super(message);
    this.reason = reason;
  }
}

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'] as const;

type Detector = {
  detect(source: ImageBitmapSource): Promise<{ rawValue?: string }[]>;
};

let detectorPromise: Promise<Detector> | null = null;

/** Load the ZXing-WASM BarcodeDetector once, pointing at our self-hosted WASM. */
function getDetector(): Promise<Detector> {
  detectorPromise ??= import('barcode-detector/ponyfill')
    .then((m) => {
      m.setZXingModuleOverrides({
        locateFile: (path: string) =>
          path.endsWith('.wasm') ? zxingWasmUrl : path,
      });
      return new m.BarcodeDetector({ formats: [...FORMATS] });
    })
    .catch((err) => {
      detectorPromise = null;
      throw err;
    });
  return detectorPromise;
}

/**
 * Request an ambient/mixable audio session on iOS Safari 16.4+ so opening the
 * camera or playing the scan confirmation beep never pauses music or podcasts
 * playing from another app.
 */
export function ensureAmbientAudioSession(): void {
  try {
    const nav = navigator as Navigator & {
      audioSession?: { type: string };
    };
    if (nav.audioSession && nav.audioSession.type !== 'ambient') {
      nav.audioSession.type = 'ambient';
    }
  } catch {
    // Browser lacks AudioSession API or rejected the hint.
  }
}

export async function startCamera(video: HTMLVideoElement): Promise<MediaStream> {
  ensureAmbientAudioSession();
  if (!window.isSecureContext) {
    throw new ScanError(
      'insecure-context',
      'Scanning needs a secure (https) connection.',
    );
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new ScanError('unsupported', "This browser can't use the camera.");
  }

  let stream: MediaStream;
  try {
    // Request 720p+ on the rear camera so thin 1D UPC/EAN bars stay sharp on iOS.
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
    }
  } catch (err) {
    const name = (err as DOMException).name;
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      throw new ScanError(
        'permission-denied',
        'Camera access was blocked. Allow it in your browser settings to scan.',
      );
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      throw new ScanError('no-camera', 'No camera found on this device.');
    }
    throw new ScanError('unsupported', "The camera couldn't be started.");
  }

  // Re-assert ambient audio session after getUserMedia in case iOS camera
  // activation touched the audio session, and configure the preview video as
  // strictly silent/non-remote so WebKit never claims a playback session.
  ensureAmbientAudioSession();
  video.defaultMuted = true;
  video.muted = true;
  video.volume = 0;
  video.playsInline = true;
  if ('disableRemotePlayback' in video) {
    (video as HTMLVideoElement & { disableRemotePlayback?: boolean }).disableRemotePlayback =
      true;
  }
  video.srcObject = stream;
  await video.play();
  return stream;
}

export function stopCamera(stream: MediaStream | null): void {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

/** Whether the active video track exposes a controllable camera torch/flashlight. */
export function supportsTorch(stream: MediaStream | null): boolean {
  const track = stream?.getVideoTracks()[0];
  if (!track || typeof track.getCapabilities !== 'function') return false;
  try {
    const caps = track.getCapabilities() as MediaTrackCapabilities & {
      torch?: boolean;
    };
    return Boolean(caps.torch);
  } catch {
    return false;
  }
}

/** Toggle the rear camera flashlight; returns true if the constraint succeeded. */
export async function setTorch(
  stream: MediaStream | null,
  on: boolean,
): Promise<boolean> {
  const track = stream?.getVideoTracks()[0];
  if (!track) return false;
  try {
    await track.applyConstraints({
      advanced: [{ torch: on } as MediaTrackConstraintSet],
    });
    return true;
  } catch {
    return false;
  }
}

export interface DetectLoopOptions {
  /** Keep scanning after each hit instead of stopping on the first barcode. */
  continuous?: boolean;
  /** Ignore repeats of the same barcode for this long in continuous mode. */
  cooldownMs?: number;
  /** Called if the detector fails to initialize (e.g. WASM load failure). */
  onError?: (message: string) => void;
}

/**
 * Poll the video for barcodes. In single-scan mode the callback fires once and
 * detection halts; in continuous mode it keeps running with a per-code cooldown.
 */
export function detectLoop(
  video: HTMLVideoElement,
  onFound: (barcode: string) => void,
  opts: DetectLoopOptions = {},
): () => void {
  const { continuous = false, cooldownMs = 2500, onError } = opts;
  let active = true;
  let timer: number | undefined;
  const recent = new Map<string, number>();

  const detector = getDetector();
  let initFailed = false;
  void detector.catch(() => {
    if (!active) return;
    initFailed = true;
    onError?.("Couldn't start the barcode scanner engine. Try typing the digits below.");
  });

  const tick = async () => {
    if (!active || initFailed) return;
    try {
      if (video.readyState >= 2 && video.videoWidth > 0) {
        const hits = await (await detector).detect(video);
        const code = hits
          .map((h) => h.rawValue?.replace(/\D/g, '') ?? '')
          .find((c) => /^\d{6,14}$/.test(c));
        if (code && active) {
          const now = Date.now();
          const last = recent.get(code) ?? 0;
          if (!continuous || now - last >= cooldownMs) {
            recent.set(code, now);
            if (!continuous) {
              active = false;
              onFound(code);
              return;
            }
            onFound(code);
          }
        }
      }
    } catch {
      // A single failed frame is normal while focusing; keep going.
    }
    if (active) {
      timer = window.setTimeout(() => void tick(), 200);
    }
  };

  void tick();
  return () => {
    active = false;
    if (timer !== undefined) window.clearTimeout(timer);
  };
}

/** Decode a barcode from a still photo (fallback when live autofocus struggles). */
export async function detectBarcodeFromFile(file: File): Promise<string | null> {
  const detector = await getDetector();
  const bitmap = await createImageBitmap(file);
  try {
    const hits = await detector.detect(bitmap);
    const code = hits
      .map((h) => h.rawValue?.replace(/\D/g, '') ?? '')
      .find((c) => /^\d{6,14}$/.test(c));
    return code ?? null;
  } finally {
    bitmap.close();
  }
}

/**
 * Resize and compress a photo of a nutrition label to JPEG base64 (max 1600 px
 * on the long edge) so uploading from a phone is fast and text stays crisp.
 */
export async function prepareLabelPhoto(
  file: File,
  maxDim = 1600,
): Promise<{ imageBase64: string; mimeType: 'image/jpeg' }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Couldn't read that photo."));
      el.src = url;
    });
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight, 1));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error("Couldn't prepare that photo.");
    ctx.drawImage(img, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    const comma = dataUrl.indexOf(',');
    return {
      imageBase64: comma === -1 ? dataUrl : dataUrl.slice(comma + 1),
      mimeType: 'image/jpeg',
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}
