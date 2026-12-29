import type { Esn00Measurement } from '@eats/shared';
import { useSyncExternalStore } from 'react';

/**
 * The iPhone app carries these screens inside it and puts this object on
 * window before they load. In a browser it is absent and nothing here applies.
 *
 * The other side lives in the body_tracker_native repo (web/native/bridge.js).
 */
export type NativeScreen =
  | 'phone' | 'weigh' | 'held' | 'health' | 'measure' | 'voice' | 'backup' | 'diagnostics';

export type NativeFoodScaleEvent =
  | { kind: 'state'; status: 'connecting' | 'connected' | 'disconnected'; name?: string; error?: string }
  | { kind: 'measurement'; measurement: Esn00Measurement };

export interface NativeStatus {
  /** One line for the body scale: "Armed since 6:02 AM", "Capture may be off". */
  scale: string;
  scaleOk: boolean;
  held: number;
  /** Logs waiting for the server, and ones it turned down. */
  waiting: number;
  failed: number;
}

export interface NativeBridge {
  contract: 1;
  appVersion: string;
  foodScale: {
    start(): Promise<void>;
    stop(): Promise<void>;
    listen(fn: (event: NativeFoodScaleEvent) => void): () => void;
  };
  /** Resolves when the scanner is closed; codes arrive one by one. Rejects when there is no camera. */
  scan(options: { continuous: boolean }, onCode: (code: string) => void): Promise<void>;
  open(screen: NativeScreen): void;
  /** The oldest photo shared to the app and not looked at yet, once; null when there is none. */
  sharedPhoto(): Promise<File | null>;
  haptic(kind: 'success' | 'warning'): void;
  status(): NativeStatus | null;
  onStatus(fn: () => void): () => void;
}

declare global {
  interface Window {
    BodyTrackerNative?: NativeBridge;
  }
}

export const native: NativeBridge | null =
  typeof window !== 'undefined' && window.BodyTrackerNative?.contract === 1
    ? window.BodyTrackerNative
    : null;

const noStatus = () => null;
const never = () => () => {};

export function useNativeStatus(): NativeStatus | null {
  return useSyncExternalStore(native?.onStatus ?? never, native?.status ?? noStatus, noStatus);
}
