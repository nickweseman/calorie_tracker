import { guessSlot } from '@eats/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { FoodPicker } from '../components/FoodPicker.tsx';
import { FoodScaleHeaderButton } from '../components/FoodScale.tsx';
import { MealSwitch } from '../components/MealMenu.tsx';
import { MealPhotoSheet } from '../components/MealPhotoSheet.tsx';
import { QuickAddSheet } from '../components/QuickAddSheet.tsx';
import { Spinner } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { humanDate } from '../lib/labels.ts';
import { keys, useMealSlots } from '../lib/queries.ts';
import { useToday } from '../lib/useToday.ts';

/**
 * Adding food: the picker, under a header that says where it is going (slot +
 * date, including future dates for meal planning).
 */
export function Add() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const today = useToday();
  const date = params.get('date') ?? today;
  const slotsQuery = useMealSlots();
  const slots = slotsQuery.data ?? [];

  const slotParam = params.get('slot');
  const legacyMeal = params.get('meal');
  const activeSlot =
    slots.find((s) => s.id === slotParam) ??
    (legacyMeal
      ? slots.find(
          (s) =>
            s.slug?.toLowerCase() === legacyMeal.toLowerCase() ||
            s.name.toLowerCase() === legacyMeal.toLowerCase(),
        )
      : undefined) ??
    guessSlot(slots);

  const [scanning, setScanning] = useState(false);
  const [photoScanning, setPhotoScanning] = useState(false);
  const [quickAdding, setQuickAdding] = useState(false);
  const labelStatus = useQuery({
    queryKey: keys.labelStatus,
    queryFn: api.labelStatus,
    staleTime: 5 * 60_000,
  });
  const focusToken = params.get('focus');
  const initialFoodId = params.get('picked') ?? undefined;
  const at = params.get('at');
  const eatenAt =
    at && /^\d{2}:\d{2}$/.test(at)
      ? new Date(`${date}T${at}`).toISOString()
      : undefined;

  const setSlot = (nextId: string) =>
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        p.set('slot', nextId);
        p.delete('meal');
        return p;
      },
      { replace: true },
    );

  const setDate = (nextDate: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) return;
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        p.set('date', nextDate);
        return p;
      },
      { replace: true },
    );
  };

  const day = humanDate(date, today);

  if (slotsQuery.isPending && !activeSlot) {
    return <Spinner />;
  }

  return (
    <>
      <header
        className="bg-surface sticky z-10 -mx-4 -mt-5 mb-2 px-4 pt-3 pb-1"
        style={{ top: 'env(safe-area-inset-top, 0px)' }}
      >
        <div className="flex items-baseline text-lg">
          <div className="text-ink flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 text-lg font-medium">
            <h1>
              Add to
              <span className="sr-only">
                {' '}
                {activeSlot?.name ?? 'meal'}, {day}
              </span>
            </h1>
            <MealSwitch slot={activeSlot} slots={slots} onChange={setSlot} />
            <label
              className={`relative cursor-pointer underline decoration-dotted underline-offset-4 ${
                date === today ? 'text-muted font-normal' : 'text-accent'
              }`}
            >
              · {day}
              <input
                type="date"
                aria-label="Target date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="absolute inset-0 cursor-pointer opacity-0"
              />
            </label>
          </div>
          <div className="-mr-3 flex shrink-0 items-center gap-0.5">
            <FoodScaleHeaderButton />
            <button
              type="button"
              onClick={() => setQuickAdding(true)}
              aria-label="Quick add calories and macros"
              title="Quick add"
              className="text-faint active:text-accent inline-flex size-11 shrink-0 items-center justify-center"
            >
              <span aria-hidden>&#8203;</span>
              <svg
                viewBox="0 0 24 24"
                className="relative top-px size-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" />
              </svg>
            </button>
            {labelStatus.data?.enabled && (
              <button
                type="button"
                onClick={() => setPhotoScanning(true)}
                aria-label="Scan a meal photo"
                title="Scan a meal photo"
                className="text-faint active:text-accent inline-flex size-11 shrink-0 items-center justify-center"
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
                    d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.3l1.2-2h6l1.2 2h1.3A2.5 2.5 0 0 1 20 8.5v9A2.5 2.5 0 0 1 17.5 20h-11A2.5 2.5 0 0 1 4 17.5v-9Z"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <circle cx="12" cy="13" r="3.2" />
                </svg>
              </button>
            )}
            <button
              type="button"
              onClick={() => setScanning(true)}
              aria-label="Scan a barcode"
              className="text-faint active:text-accent inline-flex size-11 shrink-0 items-center justify-center"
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
        </div>
      </header>

      {activeSlot && (
        <>
          <FoodPicker
            date={date}
            slot={activeSlot}
            slots={slots}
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
            eatenAt={eatenAt}
            onDone={() => navigate(date === today ? '/' : `/day/${date}`)}
          />
          <MealPhotoSheet
            open={photoScanning}
            onClose={() => setPhotoScanning(false)}
            date={date}
            slot={activeSlot}
            eatenAt={eatenAt}
            onDone={() => {
              setPhotoScanning(false);
              navigate(date === today ? '/' : `/day/${date}`);
            }}
          />
          {quickAdding && (
            <QuickAddSheet
              date={date}
              slot={activeSlot}
              eatenAt={eatenAt}
              onClose={() => setQuickAdding(false)}
              onLogged={() => navigate(date === today ? '/' : `/day/${date}`)}
            />
          )}
        </>
      )}
    </>
  );
}
