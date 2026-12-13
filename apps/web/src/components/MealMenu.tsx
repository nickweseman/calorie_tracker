import type { MealSlotResponse } from '@eats/shared';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

/** Closes on a tap outside or Escape, the two ways people expect to leave. */
function useDismiss(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  close: () => void,
) {
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [ref, open, close]);
}

function MenuList({
  items,
  placement,
  className = '',
}: {
  items: { key: string; label: ReactNode; onSelect: () => void }[];
  placement: 'above' | 'below';
  className?: string;
}) {
  return (
    <ul
      role="menu"
      className={`bg-raised border-line absolute z-30 min-w-44 overflow-hidden rounded-xl border py-1 shadow-lg ${
        placement === 'above' ? 'bottom-full mb-2' : 'top-full mt-1'
      } ${className}`}
    >
      {items.map((item) => (
        <li key={item.key} role="none">
          <button
            type="button"
            role="menuitem"
            onClick={item.onSelect}
            className="text-ink active:bg-surface flex min-h-11 w-full items-center px-4 text-left text-sm"
          >
            {item.label}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The active meal slot as a tappable word in a sentence that opens a menu of the others. */
export function MealSwitch({
  slot,
  slots,
  onChange,
}: {
  slot: MealSlotResponse | undefined;
  slots: MealSlotResponse[];
  onChange: (slotId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const others = slots.filter((s) => s.id !== slot?.id);

  if (!slot) return null;
  if (others.length === 0) {
    return <span className="text-ink font-medium">{slot.name}</span>;
  }

  return (
    <span ref={ref} className="relative inline-block">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Meal: ${slot.name}. Change`}
        onClick={() => setOpen(!open)}
        className="text-accent inline-flex min-h-11 items-center gap-0.5 underline decoration-dotted underline-offset-4"
      >
        {slot.name}
        <Chevron />
      </button>
      {open && (
        <MenuList
          placement="below"
          items={others.map((s) => ({
            key: s.id,
            label: s.name,
            onSelect: () => {
              setOpen(false);
              onChange(s.id);
            },
          }))}
        />
      )}
    </span>
  );
}

/**
 * "Add 3 to 4 PM Meal", with the other slots behind the arrow beside it.
 */
export function AddSplitButton({
  slot,
  slots,
  label,
  onAdd,
  disabled,
  pending,
}: {
  slot: MealSlotResponse | undefined;
  slots: MealSlotResponse[];
  label: (slotName: string) => string;
  onAdd: (slotId: string) => void;
  disabled?: boolean;
  pending?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const off = disabled || pending || !slot;
  const others = slots.filter((s) => s.id !== slot?.id);

  if (others.length === 0) {
    return (
      <button
        type="button"
        disabled={off}
        onClick={() => slot && onAdd(slot.id)}
        className="bg-accent text-surface min-h-11 w-full rounded-full px-5 text-[15px] font-medium active:brightness-95 disabled:opacity-50"
      >
        {pending ? 'Adding…' : label(slot?.name ?? 'meal')}
      </button>
    );
  }

  return (
    <div ref={ref} className="relative flex">
      <button
        type="button"
        disabled={off}
        onClick={() => slot && onAdd(slot.id)}
        className="bg-accent text-surface min-h-11 flex-1 rounded-l-full pr-3 pl-5 text-[15px] font-medium active:brightness-95 disabled:opacity-50"
      >
        {pending ? 'Adding…' : label(slot?.name ?? 'meal')}
      </button>
      <button
        type="button"
        disabled={off}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Add to a different meal"
        onClick={() => setOpen(!open)}
        className="bg-accent text-surface border-surface/30 grid min-h-11 w-12 place-items-center rounded-r-full border-l active:brightness-95 disabled:opacity-50"
      >
        <Chevron />
      </button>
      {open && (
        <MenuList
          placement="above"
          className="right-0"
          items={others.map((s) => ({
            key: s.id,
            label: label(s.name),
            onSelect: () => {
              setOpen(false);
              onAdd(s.id);
            },
          }))}
        />
      )}
    </div>
  );
}

function Chevron() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}
