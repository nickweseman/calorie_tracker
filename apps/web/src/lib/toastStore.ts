import { useSyncExternalStore } from 'react';

export interface AppToast {
  id: number;
  message: string;
  tone: 'error' | 'info';
  actionLabel?: string | undefined;
  onAction?: (() => void) | undefined;
}

let current: AppToast | null = null;
let seq = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function showToast(
  message: string,
  opts?: {
    tone?: 'error' | 'info';
    durationMs?: number;
    actionLabel?: string;
    onAction?: () => void;
  },
) {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  const id = ++seq;
  current = {
    id,
    message,
    tone: opts?.tone ?? 'error',
    actionLabel: opts?.actionLabel,
    onAction: opts?.onAction,
  };
  emit();
  const duration = opts?.durationMs ?? 6000;
  if (duration > 0) {
    timer = setTimeout(() => {
      if (current?.id === id) {
        current = null;
        emit();
      }
    }, duration);
  }
}

export function dismissToast() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (current) {
    current = null;
    emit();
  }
}

export function useAppToast(): AppToast | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => null,
  );
}
