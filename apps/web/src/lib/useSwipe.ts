import { useRef, useState, type TouchEvent } from 'react';

/** Past this, releasing commits the move. */
const COMMIT_DISTANCE = 70;
/** Movement before we decide whether this is a horizontal swipe or a scroll. */
const AXIS_LOCK = 10;
/** Furthest the view will travel, however hard you pull. */
const MAX_PULL = 28;
/** A blocked direction barely gives at all. */
const MAX_PULL_BLOCKED = 10;

/**
 * Asymptotic resistance: the view follows closely at first and then stiffens,
 * approaching the limit without ever reaching it. Moving the whole page one
 * to one felt loose and made the page look like it was falling over; this
 * reads as tension against a stop instead.
 */
function damp(distance: number, limit: number): number {
  return Math.sign(distance) * limit * (1 - Math.exp(-Math.abs(distance) / limit));
}

/** What a drag under way would do; changes only a few times in one. */
export interface SwipeState {
  direction: 'left' | 'right';
  /** Whether releasing now would actually navigate. */
  willCommit: boolean;
}

/**
 * Horizontal swipe with live feedback.
 *
 * The axis locks after a few pixels so a vertical scroll is never hijacked --
 * the day view is a long list, and a swipe that fired on an angled flick would
 * change the date while you were reading it. A direction that cannot be
 * travelled still moves, but only slightly, so the gesture registers as
 * refused rather than ignored.
 *
 * The movement is written straight to the element: a finger reports a move
 * every frame, and rendering the whole day for each one is what made the
 * swipe stutter. State changes only when the answer does.
 */
export function useSwipe(handlers: {
  onLeft?: () => void;
  onRight?: () => void;
  canLeft?: boolean;
  canRight?: boolean;
  /** Off while something else owns the gesture, such as dragging an entry. */
  enabled?: boolean;
}) {
  const { canLeft = true, canRight = true, enabled = true } = handlers;
  const start = useRef<{ x: number; y: number } | null>(null);
  const axis = useRef<'undecided' | 'horizontal' | 'vertical'>('undecided');
  const ref = useRef<HTMLDivElement | null>(null);
  const live = useRef<SwipeState | null>(null);
  const [state, setState] = useState<SwipeState | null>(null);

  const show = (next: SwipeState | null) => {
    const now = live.current;
    live.current = next;
    if (now?.direction !== next?.direction || now?.willCommit !== next?.willCommit)
      setState(next);
  };

  const reset = () => {
    const wasDragging = axis.current === 'horizontal';
    axis.current = 'undecided';
    start.current = null;
    if (!wasDragging) return;
    const el = ref.current;
    if (el) {
      el.style.transition = 'transform 150ms ease-out';
      // Removed, not zeroed: a transform that stays keeps the whole page in
      // its own layer.
      el.style.transform = '';
    }
    show(null);
  };

  return {
    swipe: state,
    ref,
    handlers: {
      onTouchStart: (e: TouchEvent) => {
        const touch = e.touches[0];
        if (!enabled || !touch) return;
        start.current = { x: touch.clientX, y: touch.clientY };
        axis.current = 'undecided';
      },

      onTouchMove: (e: TouchEvent) => {
        const from = start.current;
        const touch = e.touches[0];
        if (!from || !touch) return;

        const dx = touch.clientX - from.x;
        const dy = touch.clientY - from.y;

        if (axis.current === 'undecided') {
          if (Math.abs(dx) < AXIS_LOCK && Math.abs(dy) < AXIS_LOCK) return;
          axis.current = Math.abs(dx) > Math.abs(dy) ? 'horizontal' : 'vertical';
        }
        if (axis.current !== 'horizontal') return;

        // Swiping left moves forward in time, matching the arrow on that side.
        const blocked = dx < 0 ? !canLeft : !canRight;
        const offset = damp(dx, blocked ? MAX_PULL_BLOCKED : MAX_PULL);
        const el = ref.current;
        if (el) {
          el.style.transition = 'none';
          el.style.transform = `translateX(${offset}px)`;
        }
        show({
          direction: dx < 0 ? 'left' : 'right',
          willCommit: !blocked && Math.abs(dx) >= COMMIT_DISTANCE,
        });
      },

      onTouchEnd: () => {
        const done = live.current;
        reset();
        if (!done?.willCommit) return;
        if (done.direction === 'left') handlers.onLeft?.();
        else handlers.onRight?.();
      },

      onTouchCancel: reset,
    },
  };
}
