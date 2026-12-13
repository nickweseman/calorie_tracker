import { round, type FoodResponse } from '@eats/shared';
import { useRef, type ReactNode, type Ref } from 'react';
import type { Slot, WeighIn } from '../lib/useWeighIn.ts';
import { Marquee } from './Marquee.tsx';
import { Button, EstimatedMark } from './ui.tsx';

/**
 * Where weights go in: the first segment of the field it shares with search.
 * The numbers it holds move out into the list above as soon as each one is
 * finished. Unstyled on its own -- the field around it draws the border.
 */
export function WeightsInput({
  weighIn,
  onNext,
  ref,
}: {
  weighIn: WeighIn;
  /** Done typing weights: go and find the foods. */
  onNext: () => void;
  ref?: Ref<HTMLInputElement>;
}) {
  return (
    <input
      ref={ref}
      value={weighIn.text}
      onChange={(e) => weighIn.setText(e.target.value)}
      onKeyDown={(e) => {
        // Enter is the separator every keypad has; Android's number pad
        // often has no space key at all.
        if (e.key === 'Enter') {
          e.preventDefault();
          // Enter after a number finishes it; Enter on an empty field
          // means that was the last one, so on to search.
          if (weighIn.text.trim() === '') onNext();
          else weighIn.commit();
        } else if (e.key === 'Backspace' && weighIn.text === '') {
          weighIn.removeLastSlot();
        }
      }}
      onBlur={() => weighIn.commit()}
      inputMode="decimal"
      enterKeyHint="next"
      autoComplete="off"
      aria-label="Weights in grams, separated by spaces"
      placeholder="45 13 12"
      className={`${SEGMENT} nums w-24 shrink-0 rounded-l-full pr-2 pl-4`}
    />
  );
}

/**
 * One segment of the fused weights-and-search field: no border of its own,
 * and a faint tint on whichever half has the cursor, so it is plain where
 * the next keystroke goes.
 */
export const SEGMENT =
  'text-ink placeholder:text-faint focus:bg-accent-soft/50 min-h-11 bg-transparent focus:outline-none';

/**
 * One pill, as wide as what it says -- so as many share a line as fit -- but
 * never claiming more than its share of one: a third, or for a guess, which
 * is there to be read before it is accepted, not quite half. Pills then grow
 * to fill the line.
 *
 * The cap has to be on the width a pill asks for and not on the width it may
 * grow to, which no CSS length says. So an unseen copy of the text, capped,
 * does the asking, and what you see takes whatever width that ends up with.
 */
function Pill({
  grams,
  food,
  waiting = false,
  className,
  children,
}: {
  grams: number;
  food: FoodResponse | undefined;
  /** No food picked yet: the food, if any, is a guess. */
  waiting?: boolean;
  className: string;
  children: ReactNode;
}) {
  return (
    <li className={`grid min-w-12 grow rounded-full border text-[13px] ${className}`}>
      <span
        aria-hidden
        className={`invisible col-start-1 row-start-1 flex h-0 items-center gap-1.5 overflow-hidden px-2.5 whitespace-nowrap ${
          waiting ? 'max-w-[45cqw]' : 'max-w-[calc((100cqw-19px)/3)]'
        }`}
      >
        {/* Nothing in here may shrink: it has to ask for its full width. */}
        <span className="nums shrink-0 font-medium">{round(grams)} g</span>
        {food && (
          <>
            <span className={`shrink-0 pr-1 ${waiting ? 'italic' : ''}`}>
              {food.name}
              {waiting && '?'}
            </span>
            <EstimatedMark show={food.estimated} />
          </>
        )}
      </span>
      <div className="col-start-1 row-start-1 flex w-0 min-w-full items-center">
        {children}
      </div>
    </li>
  );
}

/**
 * The plate being put together: a pill for every weight, in the
 * order they were weighed. One with its food picked is solid; tap it to
 * open it up again and pick another. One still waiting is dashed; tap it to
 * send the next food there, and tap it again to remove it. However long
 * apart the taps are: it stays chosen until a food goes on it.
 *
 * Only a pill you chose goes on the second tap, not one that is merely next
 * in line, so a first tap never removes anything.
 *
 * A waiting pill may show a guess, in italics with a question mark. Tap it
 * and pick something else to overrule it.
 *
 * Nothing here is on the log yet; AddPlate does that.
 */
export function WeighList({
  weighIn,
  guesses,
  nextId,
  onNext,
}: {
  weighIn: WeighIn;
  /** What the open weights probably are, by slot id. */
  guesses: ReadonlyMap<string, FoodResponse>;
  /** The weight the next food goes to. */
  nextId: string | null;
  onNext: () => void;
}) {
  return (
    <ul
      aria-label="On the plate, not added yet"
      className="@container flex max-h-[35vh] flex-wrap gap-1.5 overflow-y-auto"
    >
      {weighIn.slots.map((s) => {
        if (s.food)
          return (
            <Pill key={s.id} grams={s.grams} food={s.food} className="border-line">
              <button
                type="button"
                title={s.food.name}
                onClick={() => {
                  weighIn.reopen(s.id);
                  onNext();
                }}
                className="active:bg-surface flex min-h-9 min-w-0 flex-1 items-center gap-1.5 rounded-full px-2.5 text-left"
              >
                <span className="sr-only">Change </span>
                <span className="nums text-ink shrink-0 font-medium">
                  {round(s.grams)} g
                </span>
                <Marquee className="text-muted">{s.food.name}</Marquee>
                <EstimatedMark show={s.food.estimated} />
              </button>
            </Pill>
          );

        const active = nextId === s.id;
        const chosen = weighIn.tapped?.id === s.id;
        const guess = guesses.get(s.id);
        return (
          <Pill
            key={s.id}
            grams={s.grams}
            food={guess}
            waiting
            className={`border-dashed ${
              active ? 'border-accent bg-accent-soft' : 'border-faint'
            }`}
          >
            <button
              type="button"
              aria-pressed={active}
              title={guess?.name}
              onClick={() => {
                if (chosen) weighIn.removeSlot(s.id);
                else weighIn.activate(s.id);
                // Choosing where the next food goes is choosing to go and
                // find it.
                onNext();
              }}
              className="flex min-h-9 min-w-0 flex-1 items-center gap-1.5 rounded-full px-2.5 text-left"
            >
              {chosen && <span className="sr-only">Remove </span>}
              <span
                className={`nums shrink-0 font-medium ${
                  active ? 'text-accent' : 'text-ink'
                }`}
              >
                {round(s.grams)} g
              </span>
              {guess ? (
                <>
                  <Marquee className="text-muted italic">{`${guess.name}?`}</Marquee>
                  <EstimatedMark show={guess.estimated} />
                  <span className="sr-only"> (a guess)</span>
                </>
              ) : (
                <span className="sr-only">, no food yet</span>
              )}
            </button>
          </Pill>
        );
      })}
    </ul>
  );
}

/**
 * Puts the whole plate on the log at once, guesses included, and only when
 * every weight has a food or a guess. A tick, to share the row with the
 * field; the pills above it already say what it will add.
 */
export function AddPlate({
  weighIn,
  guesses,
  settling,
  mealLabel,
  pending,
  onConfirm,
}: {
  weighIn: WeighIn;
  /** What the open weights probably are, by slot id. */
  guesses: ReadonlyMap<string, FoodResponse>;
  /** The guesses are about to be worked out again. */
  settling: boolean;
  /** "breakfast", for the label. */
  mealLabel: string;
  pending: boolean;
  onConfirm: (slots: Slot[]) => void;
}) {
  const filled = weighIn.slots.map((s) => {
    const food = s.food ?? guesses.get(s.id);
    return food ? { ...s, food } : s;
  });
  const open = filled.filter((s) => !s.food).length;
  const guessed = weighIn.slots.filter((s) => !s.food && guesses.has(s.id)).length;

  // What the list said when the button went down. Leaving the weights field
  // finishes a half-typed number, and a fresh guess can land at any moment;
  // either would otherwise add something you had not seen.
  const shown = filled.map((s) => `${s.id}:${s.food?.id}`).join();
  const pressed = useRef<string | null>(null);

  const label =
    open > 0
      ? `Pick ${open === 1 ? 'one more food' : `${open} more foods`}`
      : `Add ${weighIn.slots.length === 1 ? 'it' : `all ${weighIn.slots.length}`} to ${mealLabel}${
          guessed > 0 ? `, ${guessed} guessed` : ''
        }`;
  return (
    <Button
      className="grid w-11 shrink-0 place-items-center px-0!"
      aria-label={label}
      title={label}
      disabled={open > 0 || pending || (guessed > 0 && settling)}
      onPointerDown={() => {
        pressed.current = shown;
      }}
      onClick={() => {
        const before = pressed.current;
        pressed.current = null;
        // Null is a keyboard press, with no time for the list to change.
        if (before === null || before === shown) onConfirm(filled);
      }}
    >
      <svg
        viewBox="0 0 24 24"
        className="size-5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        aria-hidden
      >
        <path d="m5 12.5 4.5 4.5L19 7.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </Button>
  );
}
