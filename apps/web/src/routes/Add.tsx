import { addDays, guessSlot, type SavedMealResponse } from '@eats/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { ApplyFavoriteSheet } from '../components/FavoriteMealSheets.tsx';
import { FoodPicker } from '../components/FoodPicker.tsx';
import { FoodScaleHeaderButton } from '../components/FoodScale.tsx';
import { MealSwitch } from '../components/MealMenu.tsx';
import { MealPhotoSheet } from '../components/MealPhotoSheet.tsx';
import { QuickAddSheet } from '../components/QuickAddSheet.tsx';
import { Sheet } from '../components/Sheet.tsx';
import { Button, Empty, Spinner } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { humanDate } from '../lib/labels.ts';
import { native } from '../lib/native.ts';
import { keys, useMealSlots, useSavedMeals } from '../lib/queries.ts';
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

  const scanParam = params.get('scan');
  const [scanning, setScanning] = useState(() => scanParam === '1');
  useEffect(() => {
    if (scanParam !== '1') return;
    setScanning(true);
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        p.delete('scan');
        return p;
      },
      { replace: true },
    );
  }, [scanParam, setParams]);
  const [photoScanning, setPhotoScanning] = useState(false);
  const [sharedPhoto, setSharedPhoto] = useState<File | null>(null);
  const photoParam = params.get('photo');
  useEffect(() => {
    // The iPhone app, after a photo was shared to it.
    if (photoParam !== '1' || !native) return;
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        p.delete('photo');
        return p;
      },
      { replace: true },
    );
    void native.sharedPhoto().then((file) => {
      if (!file) return;
      setSharedPhoto(file);
      setPhotoScanning(true);
    });
  }, [photoParam, setParams]);
  const [quickAdding, setQuickAdding] = useState(false);
  const [favoritesOpen, setFavoritesOpen] = useState(false);
  const [applyingFavorite, setApplyingFavorite] = useState<SavedMealResponse | null>(null);
  const [lateNightDismissed, setLateNightDismissed] = useState(false);

  const chicagoHour = (() => {
    try {
      const h = Number(
        new Intl.DateTimeFormat('en-US', {
          timeZone: 'America/Chicago',
          hour: 'numeric',
          hour12: false,
        }).format(new Date()),
      );
      return Number.isFinite(h) ? h % 24 : 12;
    } catch {
      return 12;
    }
  })();
  const showLateNightPrompt =
    !lateNightDismissed && date === today && chicagoHour >= 0 && chicagoHour < 4;
  const savedMeals = useSavedMeals();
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
        <div className="flex items-center justify-between gap-2">
          <div className="text-ink flex min-w-0 flex-1 flex-nowrap items-baseline gap-1 text-[16px] font-medium whitespace-nowrap">
            <h1 className="sr-only">
              Add to {activeSlot?.name ?? 'meal'}, {day}
            </h1>
            <MealSwitch slot={activeSlot} slots={slots} onChange={setSlot} />
            <label
              className={`relative shrink-0 cursor-pointer text-[14px] underline decoration-dotted underline-offset-4 ${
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
          <div className="-mr-2 flex shrink-0 items-center">
            <FoodScaleHeaderButton />
            <button
              type="button"
              onClick={() => setFavoritesOpen(true)}
              aria-label="Favorite meals"
              title="Favorite meals"
              className="text-faint active:text-accent inline-flex size-10 shrink-0 items-center justify-center"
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
                <path d="m12 3 2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.8 6.2 20.9l1.1-6.5-4.7-4.6 6.5-.9L12 3Z" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => setQuickAdding(true)}
              aria-label="Quick add calories and macros"
              title="Quick add"
              className="text-faint active:text-accent inline-flex size-10 shrink-0 items-center justify-center"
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
                className="text-faint active:text-accent inline-flex size-10 shrink-0 items-center justify-center"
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
              className="text-faint active:text-accent inline-flex size-10 shrink-0 items-center justify-center"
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
        {showLateNightPrompt && (
          <div className="bg-amber-500/12 border-amber-500/30 mt-1.5 flex items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-[12px]">
            <span className="text-ink">
              After midnight — still logging for yesterday ({addDays(today, -1)})?
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setDate(addDays(today, -1))}
                className="text-accent font-semibold underline underline-offset-4"
              >
                Yesterday
              </button>
              <button
                type="button"
                onClick={() => setLateNightDismissed(true)}
                aria-label="Dismiss"
                className="text-faint px-1"
              >
                ×
              </button>
            </div>
          </div>
        )}
      </header>

      {date < today && (
        <div className="bg-warn/10 border-warn/30 text-warn mb-3 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[12px]">
          <span>Logging to {day} ({date})</span>
          <button
            type="button"
            onClick={() => setDate(today)}
            className="text-ink shrink-0 font-medium underline underline-offset-4"
          >
            Switch to today
          </button>
        </div>
      )}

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
            photo={sharedPhoto}
            onClose={() => {
              setPhotoScanning(false);
              setSharedPhoto(null);
            }}
            date={date}
            slot={activeSlot}
            eatenAt={eatenAt}
            onDone={() => {
              setPhotoScanning(false);
              setSharedPhoto(null);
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
          {favoritesOpen && (
            <Sheet title="Favorite meals" onClose={() => setFavoritesOpen(false)}>
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-muted text-[13px]">
                    Tap a meal to add it to {activeSlot.name} ({day}).
                  </p>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setFavoritesOpen(false);
                      navigate('/favorites');
                    }}
                  >
                    Manage
                  </Button>
                </div>
                {savedMeals.isPending && <Spinner />}
                {savedMeals.data && savedMeals.data.length === 0 && (
                  <Empty title="No favorite meals yet">
                    Save a multi-item meal from Today or the Meals tab to re-log it in one tap.
                  </Empty>
                )}
                {savedMeals.data && savedMeals.data.length > 0 && (
                  <ul className="divide-line divide-y">
                    {savedMeals.data.map((m) => (
                      <li key={m.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setFavoritesOpen(false);
                            setApplyingFavorite(m);
                          }}
                          className="active:bg-raised flex min-h-12 w-full items-center justify-between gap-3 py-2.5 text-left"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="text-ink block truncate text-sm font-medium">
                              {m.name}
                            </span>
                            <span className="text-faint block text-[12px]">
                              {m.items.length} {m.items.length === 1 ? 'item' : 'items'}
                            </span>
                          </span>
                          <span className="nums text-muted shrink-0 text-[13px] font-medium">
                            {Math.round(m.totals.kcal)} kcal
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Sheet>
          )}
          {applyingFavorite && (
            <ApplyFavoriteSheet
              meal={applyingFavorite}
              initialDate={date}
              initialSlotId={activeSlot.id}
              onApplied={() => navigate(date === today ? '/' : `/day/${date}`)}
              onClose={() => setApplyingFavorite(null)}
            />
          )}
        </>
      )}
    </>
  );
}
