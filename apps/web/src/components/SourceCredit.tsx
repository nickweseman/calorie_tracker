import type { FoodSource } from '@eats/shared';
import { useSyncExternalStore } from 'react';

const LIVE_ATTRIBUTION_KEY = 'bt.fatsecret.liveAttribution';
const listeners = new Set<() => void>();

function readLiveAttribution(): boolean {
  try {
    return window.localStorage.getItem(LIVE_ATTRIBUTION_KEY) === '1';
  } catch {
    return false;
  }
}

export function setFatSecretLiveAttribution(live: boolean): void {
  try {
    window.localStorage.setItem(LIVE_ATTRIBUTION_KEY, live ? '1' : '0');
  } catch {
    // Ignore storage errors.
  }
  for (const fn of listeners) fn();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === LIVE_ATTRIBUTION_KEY) cb();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener('storage', onStorage);
  };
}

/**
 * Whether full-surface FatSecret attribution is active (go-live mode).
 * Defaults to false (dev mode) per FatSecret's Premier Free grant email
 * ("only relevant once you have finished development and are live").
 * Flip on in Settings -> Food sources before going live or demoing.
 */
export function useFatSecretLiveAttribution(): boolean {
  return useSyncExternalStore(subscribe, readLiveAttribution, () => false);
}

/**
 * Official FatSecret Platform API HTML Attribution Snippet (unmodified, per
 * https://platform.fatsecret.com/attribution and Terms of Use Clause 1.3):
 *   <a href="https://platform.fatsecret.com">Powered by fatsecret Platform API</a>
 * Styling is applied on the wrapper element so the anchor HTML stays exact.
 */
export function SourceCredit({
  source,
  force = false,
}: {
  source: FoodSource;
  /** Always render regardless of dev mode (used in Settings -> Food sources). */
  force?: boolean;
}) {
  const live = useFatSecretLiveAttribution();
  if (source === 'fatsecret') {
    if (!force && !live) return null;
    return (
      <p className="text-faint text-[11px] [&_a]:underline [&_a]:decoration-dotted [&_a]:underline-offset-2">
        <a href="https://platform.fatsecret.com">Powered by fatsecret Platform API</a>
      </p>
    );
  }
  if (source === 'usda')
    return <p className="text-faint text-[11px]">Data: USDA FoodData Central</p>;
  return null;
}
