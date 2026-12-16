import { dismissToast, useAppToast } from '../lib/toastStore.ts';

/** Global floor toast for failed mutations and status notices. */
export function ErrorToast() {
  const toast = useAppToast();
  if (!toast) return null;

  return (
    <div
      role="status"
      aria-live="assertive"
      className="fixed inset-x-4 z-50 mx-auto max-w-lg"
      style={{ bottom: 'calc(5.25rem + env(safe-area-inset-bottom, 0px))' }}
    >
      <div
        className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-[13px] shadow-lg ${
          toast.tone === 'error'
            ? 'border-danger/30 bg-card text-ink'
            : 'border-line bg-ink text-surface'
        }`}
      >
        <span className="min-w-0 flex-1 leading-snug">{toast.message}</span>
        <div className="flex shrink-0 items-center gap-2">
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              onClick={() => {
                const fn = toast.onAction;
                dismissToast();
                fn?.();
              }}
              className="text-accent min-h-8 px-1.5 font-semibold underline underline-offset-4"
            >
              {toast.actionLabel}
            </button>
          )}
          <button
            type="button"
            onClick={dismissToast}
            aria-label="Dismiss"
            className="text-faint active:text-ink grid size-8 place-items-center rounded-full text-base"
          >
            ×
          </button>
        </div>
      </div>
    </div>
  );
}
