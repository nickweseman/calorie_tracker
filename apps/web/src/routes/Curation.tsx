import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { FoodCurationEditor } from '../components/FoodCurationEditor.tsx';
import { FoodIcon } from '../components/FoodIcon.tsx';
import { SourceBadge } from '../components/SourceBadge.tsx';
import { Button, Card, Empty, ErrorNote, Spinner } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { keys } from '../lib/queries.ts';

/**
 * Dedicated batch curation screen (Phase 14 WS3):
 * Frequency-ranked queue over ALL logged/custom foods (uncapped), with resumable
 * "X polished" progress and Save & Next stepping.
 */
export function Curation() {
  const navigate = useNavigate();
  const queue = useQuery({
    queryKey: keys.curationQueue,
    queryFn: api.curationQueue,
  });

  const [onlyUnpolished, setOnlyUnpolished] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showList, setShowList] = useState(false);
  const editorCardRef = useRef<HTMLDivElement>(null);

  const allItems = queue.data?.items ?? [];
  const visibleItems = onlyUnpolished
    ? allItems.filter((f) => !f.curatedAt)
    : allItems;

  const activeIndex = selectedId
    ? Math.max(
        0,
        visibleItems.findIndex((f) => f.id === selectedId),
      )
    : 0;
  const activeFood = visibleItems[activeIndex] ?? visibleItems[0] ?? null;

  const selectAndAnchor = (id: string | null) => {
    setSelectedId(id);
    // Keep the editor card header cleanly in view without a jarring jump to page top.
    const el = editorCardRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      if (rect.top < 0 || rect.top > window.innerHeight * 0.45) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  };

  const goRelative = (delta: number) => {
    if (visibleItems.length === 0) return;
    const nextIdx = (activeIndex + delta + visibleItems.length) % visibleItems.length;
    selectAndAnchor(visibleItems[nextIdx]!.id);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-ink text-lg font-semibold">Polish foods</h1>
          {queue.data && (
            <p className="text-muted text-[12px]">
              <span className="nums text-ink font-semibold">{queue.data.polished}</span> of{' '}
              <span className="nums">{queue.data.total}</span> polished · logged first, then
              recently added
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="border-line text-muted min-h-9 shrink-0 rounded-full border px-3 text-[12px]"
        >
          Done
        </button>
      </div>

      {queue.data && queue.data.total > 0 && (
        <div className="space-y-2">
          <div className="bg-raised h-2 overflow-hidden rounded-full">
            <div
              className="bg-accent h-full rounded-full transition-all duration-300"
              style={{
                width: `${Math.min(100, Math.round((queue.data.polished / queue.data.total) * 100))}%`,
              }}
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="bg-card border-line inline-flex rounded-full border p-0.5 text-[12px]">
              <button
                type="button"
                onClick={() => {
                  setOnlyUnpolished(true);
                  setSelectedId(null);
                }}
                className={`min-h-8 rounded-full px-3 font-medium ${
                  onlyUnpolished ? 'bg-accent text-surface' : 'text-muted'
                }`}
              >
                Unpolished ({queue.data.total - queue.data.polished})
              </button>
              <button
                type="button"
                onClick={() => {
                  setOnlyUnpolished(false);
                  setSelectedId(null);
                }}
                className={`min-h-8 rounded-full px-3 font-medium ${
                  !onlyUnpolished ? 'bg-accent text-surface' : 'text-muted'
                }`}
              >
                All ({queue.data.total})
              </button>
            </div>
            <button
              type="button"
              onClick={() => setShowList((v) => !v)}
              className="text-accent text-[12px] font-medium underline underline-offset-4"
            >
              {showList ? 'Hide queue' : 'Jump to food'}
            </button>
          </div>
        </div>
      )}

      {queue.isPending && <Spinner />}
      {queue.isError && <ErrorNote>Couldn&apos;t load curation queue.</ErrorNote>}

      {showList && visibleItems.length > 0 && (
        <Card>
          <ul className="divide-line max-h-64 divide-y overflow-y-auto">
            {visibleItems.map((f, idx) => (
              <li key={f.id}>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedId(f.id);
                    setShowList(false);
                  }}
                  className={`flex w-full items-center gap-2.5 py-2 text-left ${
                    activeFood?.id === f.id ? 'bg-accent-soft -mx-2 rounded-xl px-2' : ''
                  }`}
                >
                  <FoodIcon
                    foodId={f.id}
                    hasPhoto={f.hasPhoto}
                    hasManualPhoto={f.hasManualPhoto}
                    photoVersion={f.photoVersion}
                    barcode={f.barcode}
                    iconOverride={f.iconOverride}
                    attributes={f.attributes}
                    name={f.name}
                    brand={f.brand}
                    size="sm"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-ink truncate text-[13px] font-medium">{f.name}</p>
                    <p className="text-faint nums text-[11px]">
                      #{idx + 1} ·{' '}
                      {(f.logCount ?? 0) > 0 ? `Logged ${f.logCount}×` : 'Not logged yet'}
                      {f.curatedAt ? ' · ✓ Polished' : ''}
                    </p>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {queue.data && visibleItems.length === 0 && (
        <div className="space-y-3 text-center">
          <Empty title={onlyUnpolished ? 'All caught up!' : 'No foods to polish yet'}>
            {onlyUnpolished
              ? `All ${queue.data.total} of your foods are polished.`
              : 'Log a few foods first and they will appear here ranked by frequency.'}
          </Empty>
          {onlyUnpolished && queue.data.total > 0 && (
            <Button type="button" variant="ghost" onClick={() => setOnlyUnpolished(false)}>
              Review all {queue.data.total} foods
            </Button>
          )}
        </div>
      )}

      {activeFood && (
        <div ref={editorCardRef}>
          <Card>
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="bg-surface text-muted nums rounded-full px-2.5 py-0.5 text-[11px] font-medium">
                {activeIndex + 1} of {visibleItems.length} ·{' '}
                {(activeFood.logCount ?? 0) > 0
                  ? `Logged ${activeFood.logCount}×`
                  : 'Not logged yet'}
              </span>
              <SourceBadge
                source={activeFood.source}
                estimated={activeFood.estimated}
                oneOff={activeFood.oneOff}
              />
            </div>
            <div className="flex items-center gap-2 text-[12px]">
              <button
                type="button"
                onClick={() => goRelative(-1)}
                className="text-muted active:text-ink px-1.5 py-1"
              >
                ← Prev
              </button>
              <button
                type="button"
                onClick={() => goRelative(1)}
                className="text-muted active:text-ink px-1.5 py-1"
              >
                Skip →
              </button>
            </div>
          </div>

          <FoodCurationEditor
            key={activeFood.id}
            food={activeFood}
            showCurateNext
            onSaveAndNext={() => {
              // When filtering to unpolished, the current item drops out of visibleItems
              // so the next unpolished item naturally slides into activeIndex.
              if (!onlyUnpolished) {
                goRelative(1);
              } else {
                const next = visibleItems[activeIndex + 1];
                selectAndAnchor(next ? next.id : null);
              }
            }}
          />
          </Card>
        </div>
      )}
    </div>
  );
}
