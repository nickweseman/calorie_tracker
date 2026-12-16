import { useCallback, useEffect, useRef, useState } from 'react';

/** Long enough not to fire while you are starting a scroll or a day swipe. */
const LONG_PRESS_MS = 350;
/** Holding stationary this long (without dragging away) triggers long-press remove. */
const HOLD_REMOVE_MS = 550;
/** Move further than this before the press lands and it was never a drag. */
const MOVE_TOLERANCE = 8;
/** Move further than this once dragging starts and it is a drag, not a stationary hold. */
const DRAG_MOVE_TOLERANCE = 12;
/** Within this of a screen edge, the page creeps so off-screen meals are reachable. */
const EDGE = 72;
const EDGE_SPEED = 12;

export interface MealDragState {
  entryId: string;
  label: string;
  from: string;
  over: string | null;
}

/**
 * Drag an entry from one meal slot to another.
 */
export function useMealDrag(
  onDrop: (entryId: string, slotId: string) => void,
  onLongPress?: (entryId: string) => void,
) {
  const [state, setState] = useState<MealDragState | null>(null);
  const live = useRef<MealDragState | null>(null);
  const sections = useRef(new Map<string, { slotId: string; el: HTMLElement }>());
  const dragged = useRef(false);
  // Where the finger is, and the label under it. Moved directly rather than
  // through state, so a drag does not render the whole day every frame.
  const at = useRef({ x: 0, y: 0 });
  const ghostEl = useRef<HTMLElement | null>(null);
  const place = () => {
    const { x, y } = at.current;
    if (ghostEl.current)
      ghostEl.current.style.transform = `translate(${x}px, ${y}px) translate(-50%, -140%)`;
  };
  const ghost = useCallback((el: HTMLElement | null) => {
    ghostEl.current = el;
    if (el) place();
  }, []);

  // Rows must scroll the page until a press lands, so they cannot declare
  // touch-action: none, and by the time it lands the browser has decided
  // whether anyone may stop the scroll. So the listener is always there, and
  // only says no during a drag.
  useEffect(() => {
    const block = (ev: TouchEvent) => {
      if (live.current) ev.preventDefault();
    };
    document.addEventListener('touchmove', block, { passive: false });
    return () => document.removeEventListener('touchmove', block);
  }, []);

  const apply = useCallback((next: MealDragState | null) => {
    live.current = next;
    setState(next);
  }, []);

  const register = useCallback(
    (key: string, slotId: string) => (el: HTMLElement | null) => {
      if (el) sections.current.set(key, { slotId, el });
      else sections.current.delete(key);
    },
    [],
  );

  /** Measured live: the page can scroll under the finger while dragging. */
  const mealAt = (y: number): string | null => {
    for (const { slotId, el } of sections.current.values()) {
      const r = el.getBoundingClientRect();
      if (y >= r.top && y <= r.bottom) return slotId;
    }
    return null;
  };

  const start = (
    e: React.PointerEvent,
    entry: { id: string; label: string; slotId: string; canLongPress?: boolean },
  ) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;
    let lastY = startY;
    let raf = 0;
    let holdTimer: number | undefined;

    const blockMenu = (ev: Event) => ev.preventDefault();

    const cleanup = () => {
      clearTimeout(timer);
      if (holdTimer !== undefined) {
        clearTimeout(holdTimer);
        holdTimer = undefined;
      }
      cancelAnimationFrame(raf);
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      document.removeEventListener('contextmenu', blockMenu);
      document.documentElement.classList.remove('dragging');
    };

    const hover = (over: string | null) => {
      if (live.current && live.current.over !== over) apply({ ...live.current, over });
    };

    const creep = () => {
      if (!dragging) return;
      const dy =
        lastY < EDGE ? -EDGE_SPEED : lastY > window.innerHeight - EDGE ? EDGE_SPEED : 0;
      if (dy !== 0) {
        window.scrollBy(0, dy);
        hover(mealAt(lastY));
      }
      raf = requestAnimationFrame(creep);
    };

    const begin = () => {
      dragging = true;
      navigator.vibrate?.(12);
      document.addEventListener('contextmenu', blockMenu);
      document.documentElement.classList.add('dragging');
      at.current = { x: startX, y: startY };
      apply({
        entryId: entry.id,
        label: entry.label,
        from: entry.slotId,
        over: entry.slotId,
      });
      raf = requestAnimationFrame(creep);
    };

    const onMove = (ev: PointerEvent) => {
      lastY = ev.clientY;
      if (!dragging) {
        const moved =
          Math.abs(ev.clientX - startX) > MOVE_TOLERANCE ||
          Math.abs(ev.clientY - startY) > MOVE_TOLERANCE;
        if (moved) cleanup();
        return;
      }
      if (live.current) {
        if (
          holdTimer !== undefined &&
          (Math.abs(ev.clientX - startX) > DRAG_MOVE_TOLERANCE ||
            Math.abs(ev.clientY - startY) > DRAG_MOVE_TOLERANCE)
        ) {
          clearTimeout(holdTimer);
          holdTimer = undefined;
        }
        at.current = { x: ev.clientX, y: ev.clientY };
        place();
        hover(mealAt(ev.clientY));
      }
    };

    const onUp = () => {
      const wasDragging = dragging;
      const s = live.current;
      cleanup();
      apply(null);
      if (!wasDragging) return;

      // The click that follows a press would open the entry sheet.
      dragged.current = true;
      setTimeout(() => {
        dragged.current = false;
      }, 400);

      if (s && s.over && s.over !== s.from) {
        navigator.vibrate?.(8);
        onDrop(s.entryId, s.over);
      }
    };

    const timer = window.setTimeout(begin, LONG_PRESS_MS);
    if (onLongPress && entry.canLongPress !== false) {
      holdTimer = window.setTimeout(() => {
        holdTimer = undefined;
        cleanup();
        apply(null);
        // Suppress the tap/click that follows lifting the finger.
        dragged.current = true;
        setTimeout(() => {
          dragged.current = false;
        }, 400);
        navigator.vibrate?.(16);
        onLongPress(entry.id);
      }, HOLD_REMOVE_MS);
    }
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  };

  return {
    state,
    /** Ref for the label that follows the finger. */
    ghost,
    register,
    /** Spread onto the row that should be draggable. */
    rowProps: (entry: {
      id: string;
      label: string;
      slotId: string;
      canLongPress?: boolean;
    }) => ({
      onPointerDown: (e: React.PointerEvent) => start(e, entry),
    }),
    /** True once per drag, so the click it ends with can be ignored. */
    consumeClick: () => {
      if (!dragged.current) return false;
      dragged.current = false;
      return true;
    },
  };
}
