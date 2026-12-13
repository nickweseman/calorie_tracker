import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

/** Slow enough to read along with. */
const PX_PER_SECOND = 18;

/** The share of each pass spent moving; the rest is the pause at each end. */
const MOVING = 0.7;

/** Every pass takes at least this long, so a short overhang doesn't twitch. */
const MIN_SECONDS = 3;

/**
 * One line of text that, when it is too long for its space, drifts slowly to
 * its end and back again. Text that fits stays still, and with reduced motion
 * asked for it is cut short with an ellipsis instead.
 */
export function Marquee({
  children,
  className = '',
}: {
  children: string;
  className?: string;
}) {
  const outer = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(0);

  useLayoutEffect(() => {
    const box = outer.current;
    const text = inner.current;
    if (!box || !text) return;
    // Layout widths, which the animation's transform does not change. Both
    // are watched: the box changes as pills come and go, the text when the
    // web font arrives.
    const measure = () => setOver(Math.max(0, text.offsetWidth - box.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(text);
    return () => observer.disconnect();
  }, [children]);

  // Widths are rounded, so a single pixel over may be no overhang at all.
  const moves = over > 1;
  return (
    <span
      ref={outer}
      className={`block min-w-0 truncate ${moves ? 'motion-safe:text-clip' : ''} ${className}`}
    >
      {/* Inline when still, so that the ellipsis cuts letters rather than
          dropping the whole block. */}
      <span
        ref={inner}
        // The sliver of padding is for italics, whose last letter leans out
        // of its own box and would be clipped.
        className={`pr-1 ${moves ? 'motion-safe:animate-drift motion-safe:inline-block' : ''}`}
        style={
          moves
            ? ({
                '--drift': `${-over}px`,
                animationDuration: `${Math.max(MIN_SECONDS, over / PX_PER_SECOND / MOVING)}s`,
              } as CSSProperties)
            : undefined
        }
      >
        {children}
      </span>
    </span>
  );
}
