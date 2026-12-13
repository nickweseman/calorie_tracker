import { guessMeal, MEALS, type Meal } from '@eats/shared';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { FoodPicker } from '../components/FoodPicker.tsx';
import { MealSwitch } from '../components/MealMenu.tsx';
import { humanDate } from '../lib/labels.ts';
import { useToday } from '../lib/useToday.ts';

/**
 * Adding food: the picker, under a header that says where it is going.
 *
 * Reached from the Add tab, where the meal is a guess from the time of day,
 * and from the + on a meal, which names both day and meal. Either way the
 * header stays pinned while you scroll and search, because the one thing that
 * must not be in doubt halfway through weighing a dinner is that it is going
 * to dinner, and to today.
 */
export function Add() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const today = useToday();
  const date = params.get('date') ?? today;
  const named = params.get('meal');
  const meal = MEALS.includes(named as Meal) ? (named as Meal) : guessMeal();
  const [scanning, setScanning] = useState(false);
  const focusToken = params.get('focus');
  const initialFoodId = params.get('picked') ?? undefined;
  // "15:00" from a snack line's +, when now is not in that gap.
  const at = params.get('at');
  const eatenAt =
    at && /^\d{2}:\d{2}$/.test(at)
      ? new Date(`${date}T${at}`).toISOString()
      : undefined;

  // In the URL rather than in state, so a reload or the back button keeps it.
  const setMeal = (next: Meal) =>
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        p.set('meal', next);
        return p;
      },
      { replace: true },
    );

  const day = humanDate(date, today);

  return (
    <>
      <header
        className="bg-surface sticky z-10 -mx-4 -mt-5 mb-2 px-4 pt-3 pb-1"
        style={{ top: 'env(safe-area-inset-top, 0px)' }}
      >
        <div className="flex items-baseline text-lg">
          {/* The heading reads as a sentence; the meal menu sits beside it
            rather than inside it, so a screen reader announces the heading
            as "Add to lunch, Today" and not as a list of every meal. */}
          <div className="text-ink flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 text-lg font-medium">
            <h1>
              Add to
              <span className="sr-only">
                {' '}
                {meal}, {day}
              </span>
            </h1>
            <MealSwitch meal={meal} onChange={setMeal} />
            <span
              aria-hidden
              className={date === today ? 'text-muted font-normal' : 'text-accent'}
            >
              · {day}
            </span>
          </div>
          {/* Up here and faint: scanning is for the odd new packet, and the bar
              under your thumb is for what you do at every meal.
              The empty character gives it a line of text to share the
              heading's baseline with, and the pixel centres it on the small
              letters. */}
          <button
            type="button"
            onClick={() => setScanning(true)}
            aria-label="Scan a barcode"
            className="text-faint active:text-accent -mr-3 inline-flex size-11 shrink-0 items-center justify-center"
          >
            <span aria-hidden>&#8203;</span>
            <svg
              viewBox="0 0 24 24"
              className="relative top-px size-5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden
            >
              <path
                d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M11 8v8M15 8v8"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      </header>

      <FoodPicker
        date={date}
        meal={meal}
        autoFocusToken={focusToken ?? undefined}
        initialFoodId={initialFoodId}
        onInitialFoodHandled={() =>
          setParams(
            (prev) => {
              const p = new URLSearchParams(prev);
              p.delete('picked');
              return p;
            },
            { replace: true },
          )
        }
        scanning={scanning}
        onScanClose={() => setScanning(false)}
        eatenAt={meal === 'snack' ? eatenAt : undefined}
        onDone={() => navigate(date === today ? '/' : `/day/${date}`)}
      />
    </>
  );
}
