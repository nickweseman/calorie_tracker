import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** A bottom sheet: reachable with a thumb, and dismissable with Escape. */
export function Sheet({
  title,
  titleMark,
  beforeClose,
  onClose,
  children,
}: {
  title: string;
  /** Drawn after the title, such as the mark on an estimated food. */
  titleMark?: ReactNode;
  /** Return false to block dismissal BEFORE playing the leave animation (e.g. dirty guard). */
  beforeClose?: () => boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  // Dismissing plays the sheet back down before it is unmounted. Only the
  // dismissals the sheet owns -- the backdrop and Escape -- can wait for it;
  // a sheet closed by its own Save button is already done with and goes at
  // once, which also feels right: you finished, it is gone.
  const [leaving, setLeaving] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const beforeCloseRef = useRef(beforeClose);
  beforeCloseRef.current = beforeClose;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closedRef = useRef(false);

  const finishClose = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    onCloseRef.current();
  }, []);

  const dismiss = useCallback(() => {
    if (beforeCloseRef.current && !beforeCloseRef.current()) {
      // Bring any inline discard confirmation banner at the top of the sheet into view.
      dialogRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setLeaving(true);
  }, []);

  // Fallback timer so a skipped animationend (reduced-motion / WebKit quirk) can
  // never leave the sheet frozen in `leaving` state.
  useEffect(() => {
    if (!leaving) return;
    const t = window.setTimeout(finishClose, 220);
    return () => window.clearTimeout(t);
  }, [leaving, finishClose]);

  useEffect(() => {
    const resetScroll = () => {
      if (dialogRef.current) dialogRef.current.scrollTop = 0;
    };
    resetScroll();
    const raf = requestAnimationFrame(resetScroll);
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss();
    };
    document.addEventListener('keydown', onKey);
    // Lock page scroll once on mount and restore the true original value on unmount.
    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [dismiss]);

  // Rendered into the body, not where it was written. The day view wraps its
  // content in a positioned, z-indexed element so the swipe glow can sit
  // behind it, and that makes a stacking context: a sheet opened from inside
  // it was trapped below the tab bar however high its own z-index went, so
  // the tab bar painted over the button at the bottom of the sheet and no
  // amount of scrolling could reach it.
  return createPortal(
    <div className="fixed inset-0 z-40 flex flex-col justify-end">
      <button
        type="button"
        aria-label="Close"
        onClick={dismiss}
        className={`absolute inset-0 bg-black/55 ${
          leaving ? 'animate-fade-out' : 'animate-fade-in'
        }`}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onAnimationEnd={(e) => {
          if (leaving && e.target === e.currentTarget) finishClose();
        }}
        // On a wider screen it keeps to the content column rather than
        // stretching a 100 g field across the whole window.
        className={`bg-raised border-line relative w-full overflow-y-auto rounded-t-3xl border-t p-5 sm:mx-auto sm:max-w-lg sm:border-x ${
          leaving ? 'animate-sheet-out' : 'animate-sheet-in'
        }`}
        style={{
          maxHeight: 'min(85dvh, calc(100dvh - env(safe-area-inset-top, 0px) - 1.5rem))',
          paddingBottom:
            'calc(1.25rem + max(env(safe-area-inset-bottom), var(--keyboard-inset, 0px)))',
        }}
      >
        <div className="bg-line mx-auto mb-3 h-1 w-9 rounded-full" aria-hidden />
        <div className="mb-4 flex items-start justify-between gap-2">
          <h2 className="text-ink min-w-0 flex-1 text-base font-semibold leading-snug">
            {title}
            {titleMark}
          </h2>
          <button
            type="button"
            onClick={dismiss}
            aria-label="Close"
            className="text-faint active:bg-surface active:text-ink -mt-1.5 -mr-1.5 grid size-9 shrink-0 place-items-center rounded-full text-lg leading-none"
          >
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
