import { useEffect, useId, useRef } from 'react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { round } from '@eats/shared';

const cx = (...parts: (string | false | null | undefined)[]) =>
  parts.filter(Boolean).join(' ');

export function Card({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    // A fill one step off the page and nothing else: no outline, no shadow.
    <section className={cx('bg-card rounded-card p-4', className)}>{children}</section>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'ghost' | 'danger';
};

export function Button({ variant = 'primary', className, ...props }: ButtonProps) {
  return (
    <button
      {...props}
      className={cx(
        // 44px minimum: this is a phone app and these are thumb targets.
        'press min-h-11 rounded-full px-5 text-[15px] font-medium',
        'disabled:opacity-50 disabled:pointer-events-none',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        variant === 'primary' && 'bg-accent text-surface',
        // Two pixels, not one: at this palette's contrast a hairline outline
        // disappears against the cream.
        variant === 'ghost' && 'text-ink border-line border active:bg-surface',
        variant === 'danger' &&
          'text-danger border-danger/50 border active:bg-danger/10',
        className,
      )}
    />
  );
}

/**
 * A collapsible card.
 *
 * Built on <details>, which brings keyboard operation, the right screen
 * reader announcement and find-in-page expansion without any of it being
 * written here -- and without adding state that re-renders the page.
 *
 * `hint` is what the section is worth knowing at a glance, so collapsing it
 * hides the controls rather than the answer.
 */
export function Disclosure({
  title,
  description,
  hint,
  defaultOpen,
  children,
}: {
  title: string;
  description?: string;
  hint?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <details className="group bg-card rounded-card px-4" open={defaultOpen}>
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 py-3 [&::-webkit-details-marker]:hidden">
        <span className="text-ink flex-1 text-[15px] font-semibold">{title}</span>
        {hint && <span className="text-muted nums text-[13px]">{hint}</span>}
        <svg
          viewBox="0 0 24 24"
          className="text-faint size-4 shrink-0 transition-transform group-open:rotate-180"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </summary>
      <div className="pt-1 pb-5">
        {description && <p className="text-muted mb-4 text-[13px]">{description}</p>}
        {children}
      </div>
    </details>
  );
}

/**
 * An on/off switch.
 *
 * role="switch" rather than a styled checkbox: it is announced as on or off
 * rather than checked, which is what this actually means, and the whole row
 * is the target so there is no small knob to hit.
 */
const STATUS = {
  // The asterisk it has always been, drawn.
  estimated: {
    label: 'Estimated',
    color: 'text-estimated',
    d: 'M12 4v16M5.1 8l13.8 8M18.9 8L5.1 16',
  },
  // A fork and a knife: a dish, eaten once.
  oneOff: {
    label: 'One-off',
    color: 'text-one-off',
    d: 'M4 3v5a3 3 0 0 0 6 0V3M7 3v18M17 21v-7h-3V8c0-3 1.5-5 3-5z',
  },
  // Books on a shelf: from a public nutrition database (FatSecret, USDA, Open Food Facts).
  shared: {
    label: 'Public',
    color: 'text-shared',
    d: 'M4 4v16M9 4v16M13.5 4.5l5 15M2.5 20h19',
  },
  // An eye, struck through.
  hidden: {
    label: 'Hidden',
    color: 'text-hidden',
    d: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 4l16 16',
  },
} as const;

export type Status = keyof typeof STATUS;

/** What a food is marked as: the same icon by its name and on its filter. */
export function StatusIcon({
  status,
  decorative = false,
  className = 'size-3.5',
}: {
  status: Status;
  /** Beside its own name, which already says it. */
  decorative?: boolean;
  className?: string;
}) {
  const { label, color, d } = STATUS[status];
  return (
    <svg
      viewBox="0 0 24 24"
      className={`inline-block shrink-0 ${color} ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
    >
      {!decorative && <title>{label}</title>}
      <path d={d} />
    </svg>
  );
}

/**
 * Beside the name of a food whose numbers are a guess rather than read off a
 * label.
 */
export function EstimatedMark({ show = true }: { show?: boolean }) {
  if (!show) return null;
  return (
    <StatusIcon status="estimated" className="ml-1 size-[0.85em] align-[-0.06em]" />
  );
}

/** Beside the name of a dish logged once, not kept as a food. */
export function OneOffMark({ show = true }: { show?: boolean }) {
  if (!show) return null;
  return <StatusIcon status="oneOff" className="ml-1 size-[0.9em] align-[-0.1em]" />;
}

/**
 * Before a weight that was judged rather than weighed: "~150 g". A different
 * mark from EstimatedMark, because it says a different thing -- the food's
 * values may be exact while the amount is a guess, or the other way round.
 */
export function AboutMark({ show = true }: { show?: boolean }) {
  if (!show) return null;
  return (
    <>
      <span aria-hidden className="text-accent font-semibold">
        ~
      </span>
      <span className="sr-only">about </span>
    </>
  );
}

export function Toggle({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="group flex min-h-11 w-full items-center gap-3 py-1 text-left disabled:opacity-50"
    >
      <span className="min-w-0 flex-1">
        <span className="text-ink block text-[13px] font-medium">{label}</span>
        {hint && <span className="text-faint block text-[11px]">{hint}</span>}
      </span>
      <span
        aria-hidden
        className={`relative inline-block h-6 w-10 shrink-0 rounded-full ${
          checked ? 'bg-accent' : 'bg-line'
        }`}
      >
        <span
          className={`bg-raised absolute top-0.5 left-0.5 h-5 w-5 rounded-full transition-transform duration-150 ${
            checked ? 'translate-x-4' : ''
          }`}
        />
      </span>
    </button>
  );
}

const NON_SELECTABLE_TYPES = new Set(['date', 'time', 'datetime-local', 'month', 'week', 'color', 'range', 'file', 'checkbox', 'radio']);

/**
 * Reliably select all text in an <input>, including on iOS Safari / WebKit
 * where a tap often places the caret after the focus event fires.
 */
export function selectInputContents(el: HTMLInputElement) {
  if (NON_SELECTABLE_TYPES.has(el.type)) return;
  const selectAll = () => {
    if (document.activeElement !== el) return;
    try {
      el.setSelectionRange(0, el.value.length);
    } catch {
      el.select();
    }
  };
  selectAll();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(selectAll);
  }
}

/**
 * Event props that make any raw <input> immediately ready to overwrite on
 * tap/focus (both desktop mouse click and iPhone touch).
 */
export function useAutoSelect(enabled = true) {
  const justFocused = useRef(false);
  return {
    onFocus: (e: React.FocusEvent<HTMLInputElement>) => {
      if (!enabled) return;
      justFocused.current = true;
      selectInputContents(e.currentTarget);
    },
    onMouseUp: (e: React.MouseEvent<HTMLInputElement>) => {
      if (!enabled || !justFocused.current) return;
      justFocused.current = false;
      // Prevent the mouseup from collapsing the selection placed on focus.
      if (e.currentTarget.selectionStart === e.currentTarget.selectionEnd) {
        e.preventDefault();
        selectInputContents(e.currentTarget);
      }
    },
    onBlur: () => {
      justFocused.current = false;
    },
  };
}

export function Field({
  label,
  hint,
  suffix,
  invalid,
  autoSelect = true,
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  hint?: string;
  suffix?: string;
  invalid?: boolean;
  /** Highlight the current value on focus so typing replaces it (default true). */
  autoSelect?: boolean;
}) {
  // Explicit association rather than relying on the wrapping <label>: with the
  // input nested inside another element, assistive tech was falling back to
  // the placeholder for the accessible name.
  const id = useId();
  const hintId = `${id}-hint`;
  const ref = useRef<HTMLInputElement>(null);
  const canSelect = autoSelect && !NON_SELECTABLE_TYPES.has(props.type ?? 'text');
  const selectHandlers = useAutoSelect(canSelect);

  // autoFocus focuses the input while React is still committing, which is
  // before the delegated focus listener exists -- so an onFocus handler never
  // sees that first focus and the value sits there unselected. Select it here
  // instead, and let onFocus cover every later tap.
  useEffect(() => {
    if (!canSelect) return;
    const el = ref.current;
    if (el && document.activeElement === el) selectInputContents(el);
  }, [canSelect]);

  return (
    <div className="block min-w-0">
      <label htmlFor={id} className="text-muted mb-1.5 block text-[13px] font-medium">
        {label}
      </label>
      <span className="relative block min-w-0">
        <input
          {...props}
          ref={ref}
          id={id}
          onFocus={(e) => {
            selectHandlers.onFocus(e);
            props.onFocus?.(e);
          }}
          onMouseUp={(e) => {
            selectHandlers.onMouseUp(e);
            props.onMouseUp?.(e);
          }}
          onBlur={(e) => {
            selectHandlers.onBlur();
            props.onBlur?.(e);
          }}
          aria-invalid={invalid || undefined}
          aria-describedby={hint ? hintId : undefined}
          className={cx(
            'bg-raised border-line text-ink nums h-11 min-h-11 w-full min-w-0 rounded-2xl border px-3.5',
            props.type === 'date' && 'appearance-none',
            'placeholder:text-faint focus:border-accent focus:outline-none',
            invalid && 'border-danger',
            suffix && 'pr-12',
            className,
          )}
        />
        {suffix && (
          <span className="text-faint pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm">
            {suffix}
          </span>
        )}
      </span>
      {hint && (
        <span id={hintId} className="text-faint mt-1 block text-xs">
          {hint}
        </span>
      )}
    </div>
  );
}

/**
 * Numeric field with large − and + stepper buttons flanking an auto-selecting
 * numeric input. Preferred over bare text inputs wherever a number can be
 * nudged up or down.
 */
export function StepperField({
  label,
  value,
  onChange,
  step = 1,
  min = 0,
  max,
  dp = 1,
  suffix,
  hint,
  invalid,
  autoFocus,
  inputMode = 'decimal',
  placeholder,
  ariaLabel,
  compact = false,
}: {
  label?: string;
  value: string;
  onChange: (next: string) => void;
  step?: number;
  min?: number;
  max?: number;
  dp?: number;
  suffix?: string;
  hint?: string;
  invalid?: boolean;
  autoFocus?: boolean;
  inputMode?: 'decimal' | 'numeric';
  placeholder?: string;
  ariaLabel?: string;
  compact?: boolean;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const ref = useRef<HTMLInputElement>(null);
  const selectHandlers = useAutoSelect(true);

  useEffect(() => {
    const el = ref.current;
    if (el && document.activeElement === el) selectInputContents(el);
  }, []);

  const parsed = Number.parseFloat(value.replace(',', '.'));
  const current = Number.isFinite(parsed) ? parsed : 0;
  const nudge = (dir: -1 | 1) => {
    let next = round(current + dir * step, dp);
    if (next < min) next = min;
    if (max !== undefined && next > max) next = max;
    onChange(String(next));
  };
  const atMin = Number.isFinite(parsed) && current <= min;
  const atMax = max !== undefined && Number.isFinite(parsed) && current >= max;
  const btnSize = compact ? 'size-9 text-base' : 'size-11 text-xl';

  return (
    <div className="block">
      {label && (
        <label htmlFor={id} className="text-muted mb-1.5 block text-[13px] font-medium">
          {label}
        </label>
      )}
      <div
        className={cx(
          'bg-raised flex items-center rounded-2xl border transition-colors focus-within:border-accent',
          invalid ? 'border-danger' : 'border-line',
        )}
      >
        <button
          type="button"
          onClick={() => nudge(-1)}
          disabled={atMin}
          aria-label={`Decrease ${label ?? ariaLabel ?? 'value'} by ${step}`}
          className={cx(
            'press text-ink active:bg-surface grid shrink-0 place-items-center rounded-l-2xl font-medium select-none disabled:opacity-35',
            btnSize,
          )}
        >
          −
        </button>
        <div className="relative min-w-0 flex-1">
          <input
            ref={ref}
            id={id}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onFocus={selectHandlers.onFocus}
            onMouseUp={selectHandlers.onMouseUp}
            onBlur={selectHandlers.onBlur}
            inputMode={inputMode}
            autoFocus={autoFocus}
            autoComplete="off"
            placeholder={placeholder}
            aria-label={ariaLabel ?? label}
            aria-invalid={invalid || undefined}
            aria-describedby={hint ? hintId : undefined}
            className={cx(
              'text-ink nums placeholder:text-faint w-full bg-transparent text-center font-medium focus:outline-none',
              compact ? 'min-h-9 px-1 text-[13px]' : 'min-h-11 px-2 text-[15px]',
              suffix && (compact ? 'pr-7' : 'pr-10'),
            )}
          />
          {suffix && (
            <span
              className={cx(
                'text-faint pointer-events-none absolute top-1/2 -translate-y-1/2',
                compact ? 'right-1.5 text-[11px]' : 'right-2.5 text-xs',
              )}
            >
              {suffix}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => nudge(1)}
          disabled={atMax}
          aria-label={`Increase ${label ?? ariaLabel ?? 'value'} by ${step}`}
          className={cx(
            'press text-ink active:bg-surface grid shrink-0 place-items-center rounded-r-2xl font-medium select-none disabled:opacity-35',
            btnSize,
          )}
        >
          +
        </button>
      </div>
      {hint && (
        <span id={hintId} className="text-faint mt-1 block text-xs">
          {hint}
        </span>
      )}
    </div>
  );
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="text-faint flex items-center justify-center gap-2 py-10 text-sm">
      <span
        aria-hidden
        className="border-line border-t-accent size-4 animate-spin rounded-full border-2"
      />
      {label}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="text-center py-10">
      <p className="text-muted text-sm font-medium">{title}</p>
      {children && <div className="text-faint mt-1 text-[13px]">{children}</div>}
    </div>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-danger text-[13px]">
      {children}
    </p>
  );
}
