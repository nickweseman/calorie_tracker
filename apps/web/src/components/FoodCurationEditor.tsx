import {
  GENERIC_ICON_CATEGORIES,
  GENERIC_ICON_CATEGORY_LABELS,
  searchCuratedGenericIcons,
  type FoodResponse,
  type GenericIconCategory,
  type IconCandidate,
} from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api.ts';
import { keys } from '../lib/queries.ts';
import { FoodIcon } from './FoodIcon.tsx';
import { GuidedCropEditor } from './GuidedCropEditor.tsx';
import { PhotoCaptureModal } from './PhotoCaptureModal.tsx';
import { Button, ErrorNote, Field } from './ui.tsx';

type CandidateGroupKey = 'uploaded' | 'walmart' | 'fatsecret' | 'off' | 'generic';

const GROUP_LABELS: Record<CandidateGroupKey, string> = {
  uploaded: 'Current & Uploaded',
  walmart: 'Walmart pack shots',
  fatsecret: 'FatSecret',
  off: 'Open Food Facts',
  generic: 'Curated generic',
};

const GROUP_ORDER: readonly CandidateGroupKey[] = [
  'uploaded',
  'walmart',
  'fatsecret',
  'off',
  'generic',
];

function groupOfCandidate(c: IconCandidate): CandidateGroupKey {
  if (c.source === 'uploaded') return 'uploaded';
  if (c.source === 'walmart') return 'walmart';
  if (c.source === 'fatsecret' || c.source === 'fatsecret_sibling') return 'fatsecret';
  if (c.source === 'off_upc' || c.source === 'off_search') return 'off';
  return 'generic';
}

/**
 * Per-food manual curation editor (Phase 14 WS3 + Phase 15 WS1–WS4):
 *  - Display-name override (works on FatSecret/USDA/OFF/custom; original retained & revertible)
 *  - Pin/unpin staple toggle
 *  - Grouped icon candidate picker (Walmart, FatSecret siblings, OFF multi-image, curated generics)
 *    with explicit "Current" badge and per-candidate Crop button
 *  - Take photo (camera with square framing guide) + Upload photo + Crop ANY photo source
 *    in the interactive pinch/drag/zoom/rotate GuidedCropEditor
 *  - Searchable, category-grouped generic icon picker (Fruit first)
 */
export function FoodCurationEditor({
  food,
  showCurateNext = false,
  onDirtyChange,
  onSaved,
  onSaveAndNext,
}: {
  food: FoodResponse;
  showCurateNext?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved?: (updated: FoodResponse) => void;
  onSaveAndNext?: (updated: FoodResponse) => void;
}) {
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Always hydrate authoritative food + prefs from GET /api/foods/:id so opening
  // Customize from a barcode scan or stale list can NEVER wipe existing rename/pin/icon.
  const freshFoodQuery = useQuery({
    queryKey: ['food', food.id],
    queryFn: () => api.food(food.id),
    staleTime: 0,
  });
  const hydrated = freshFoodQuery.isSuccess && freshFoodQuery.data?.id === food.id;
  const sourceFood = freshFoodQuery.data ?? food;

  const [displayName, setDisplayName] = useState(sourceFood.name);
  const [pinned, setPinned] = useState(
    sourceFood.pinnedOrder !== null && sourceFood.pinnedOrder !== undefined,
  );
  const [selectedOverride, setSelectedOverride] = useState<string | null>(
    sourceFood.iconOverride ?? null,
  );
  const [touchedName, setTouchedName] = useState(false);
  const [touchedPin, setTouchedPin] = useState(false);
  const [touchedIcon, setTouchedIcon] = useState(false);

  const [stagedPhotoDataUrl, setStagedPhotoDataUrl] = useState<string | null>(null);
  const [stagedOriginalDataUrl, setStagedOriginalDataUrl] = useState<string | null>(null);
  const [stagedCleanupBg, setStagedCleanupBg] = useState(true);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [cropSession, setCropSession] = useState<{
    src: string;
    label: string;
    originalDataUrl?: string;
  } | null>(null);

  const [showAllGenerics, setShowAllGenerics] = useState(false);
  const [genericQuery, setGenericQuery] = useState('');
  const [genericCategory, setGenericCategory] = useState<'all' | GenericIconCategory>('all');
  const [cacheBust, setCacheBust] = useState<number>(0);

  // Reset form when switching to a different food.
  useEffect(() => {
    setDisplayName(food.name);
    setPinned(food.pinnedOrder !== null && food.pinnedOrder !== undefined);
    setSelectedOverride(food.iconOverride ?? null);
    setTouchedName(false);
    setTouchedPin(false);
    setTouchedIcon(false);
    setStagedPhotoDataUrl(null);
    setStagedOriginalDataUrl(null);
    setStagedCleanupBg(true);
    setCameraOpen(false);
    setCropSession(null);
    setShowAllGenerics(false);
    setGenericQuery('');
    setGenericCategory('all');
  }, [food.id]);

  // Sync authoritative server prefs when GET /api/foods/:id resolves (only for fields not yet edited).
  useEffect(() => {
    const f = freshFoodQuery.data;
    if (!f || f.id !== food.id) return;
    if (!touchedName) setDisplayName(f.name);
    if (!touchedPin) setPinned(f.pinnedOrder !== null && f.pinnedOrder !== undefined);
    if (!touchedIcon) setSelectedOverride(f.iconOverride ?? null);
  }, [freshFoodQuery.data, food.id, touchedName, touchedPin, touchedIcon]);

  // Value-diff dirty flags against hydrated prefs (reverting a field clears dirty).
  const hydratedName = sourceFood.name;
  const hydratedPinned =
    sourceFood.pinnedOrder !== null && sourceFood.pinnedOrder !== undefined;
  const hydratedOverride = sourceFood.iconOverride ?? null;
  const dirtyName = displayName.trim() !== hydratedName.trim();
  const dirtyPin = pinned !== hydratedPinned;
  const dirtyIcon =
    selectedOverride !== hydratedOverride || stagedPhotoDataUrl !== null;
  const isDirty = dirtyName || dirtyPin || dirtyIcon;

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const candidates = useQuery({
    queryKey: keys.iconCandidates(food.id),
    queryFn: () => api.iconCandidates(food.id),
    staleTime: 60_000,
  });

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ['day'] });
    void qc.invalidateQueries({ queryKey: ['recent'] });
    void qc.invalidateQueries({ queryKey: ['search'] });
    void qc.invalidateQueries({ queryKey: keys.myFoods });
    void qc.invalidateQueries({ queryKey: keys.curationQueue });
    void qc.invalidateQueries({ queryKey: ['food', food.id] });
    void qc.invalidateQueries({ queryKey: keys.iconCandidates(food.id) });
  };

  const savePrefs = useMutation({
    mutationFn: async (opts: { curate?: boolean }) => {
      const trimmed = displayName.trim();
      const origName = sourceFood.originalName ?? sourceFood.name;
      const body: Parameters<typeof api.updateFoodPrefs>[1] = {};
      if (dirtyName) {
        body.displayName = trimmed && trimmed !== origName ? trimmed : null;
      }
      if (dirtyPin) {
        body.pinned = pinned;
      }
      if (dirtyIcon) {
        body.iconOverride = selectedOverride;
      }
      if (stagedPhotoDataUrl && selectedOverride === 'photo') {
        // Sent atomically with prefs so a failed Save never leaves a new photo live.
        body.photoDataUrl = stagedPhotoDataUrl;
        body.cleanupBackground = stagedCleanupBg;
        if (stagedOriginalDataUrl) {
          body.originalPhotoDataUrl = stagedOriginalDataUrl;
        }
      }
      if (opts.curate) {
        body.curated = true;
      }
      return api.updateFoodPrefs(food.id, body);
    },
    onSuccess: (updated, opts) => {
      setStagedPhotoDataUrl(null);
      setStagedOriginalDataUrl(null);
      setCacheBust(Date.now());
      invalidateAll();
      if (opts.curate && onSaveAndNext) onSaveAndNext(updated);
      else onSaved?.(updated);
    },
  });

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCropSession({
          src: reader.result,
          label: file.name || 'Uploaded photo',
          originalDataUrl: reader.result,
        });
      }
    };
    reader.readAsDataURL(file);
  };

  const openCropForCandidate = (c: IconCandidate) => {
    if (c.source === 'uploaded') {
      const useOrig = candidates.data?.hasOriginalPhoto;
      const photoSrc = `/api/foods/${food.id}/photo${useOrig ? '?original=1' : ''}${cacheBust ? `${useOrig ? '&' : '?'}v=${cacheBust}` : ''}`;
      setCropSession({
        src: photoSrc,
        label: useOrig ? 'Saved photo (original)' : c.label,
      });
      return;
    }
    if (/^https?:\/\//i.test(c.url)) {
      setCropSession({
        src: `/api/foods/icon-proxy?url=${encodeURIComponent(c.url)}`,
        label: c.label,
      });
      return;
    }
    setCropSession({ src: c.url, label: c.label });
  };

  const groupedCandidates = useMemo(() => {
    const list = candidates.data?.candidates ?? [];
    const groups = new Map<CandidateGroupKey, IconCandidate[]>();
    for (const c of list) {
      const k = groupOfCandidate(c);
      const arr = groups.get(k) ?? [];
      arr.push(c);
      groups.set(k, arr);
    }
    return GROUP_ORDER.filter((k) => (groups.get(k)?.length ?? 0) > 0).map((k) => ({
      key: k,
      label: GROUP_LABELS[k],
      items: groups.get(k)!,
    }));
  }, [candidates.data?.candidates]);

  const filteredGenerics = useMemo(() => {
    const searched = searchCuratedGenericIcons(genericQuery);
    if (genericCategory === 'all') return searched;
    return searched.filter((g) => g.category === genericCategory);
  }, [genericQuery, genericCategory]);

  const groupedGenerics = useMemo(() => {
    if (genericCategory !== 'all' || genericQuery.trim().length > 0) {
      return null;
    }
    return GENERIC_ICON_CATEGORIES.map((cat) => ({
      category: cat,
      label: GENERIC_ICON_CATEGORY_LABELS[cat],
      items: filteredGenerics.filter((g) => g.category === cat),
    })).filter((g) => g.items.length > 0);
  }, [filteredGenerics, genericCategory, genericQuery]);

  const originalName = sourceFood.originalName ?? sourceFood.name;
  const isRenamed = displayName.trim() !== '' && displayName.trim() !== originalName;

  return (
    <div className="space-y-4">
      {cameraOpen && (
        <PhotoCaptureModal
          onClose={() => setCameraOpen(false)}
          onCapture={(dataUrl) => {
            setCameraOpen(false);
            setCropSession({
              src: dataUrl,
              label: 'Camera photo',
              originalDataUrl: dataUrl,
            });
          }}
        />
      )}

      {/* Live preview at actual row size (56x56) */}
      <div className="bg-surface border-line flex items-center gap-3 rounded-2xl border p-3">
        <FoodIcon
          foodId={food.id}
          hasPhoto={food.hasPhoto || selectedOverride === 'photo'}
          iconOverride={
            stagedPhotoDataUrl && selectedOverride === 'photo'
              ? `url:${stagedPhotoDataUrl}`
              : selectedOverride
          }
          attributes={food.attributes}
          name={displayName || originalName}
          brand={food.brand}
          size="sm"
          cacheBust={cacheBust}
        />
        <div className="min-w-0 flex-1">
          <p className="text-ink line-clamp-2 text-[14px] leading-snug font-medium">
            {displayName.trim() || originalName}
          </p>
          {food.brand && (
            <p className="text-faint truncate text-[12px]">{food.brand}</p>
          )}
          {food.originalName && (
            <p className="text-faint truncate text-[11px]">
              Source: {food.originalName}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => {
            setTouchedPin(true);
            setPinned((p) => !p);
          }}
          aria-pressed={pinned}
          className={`min-h-9 shrink-0 rounded-full border px-3 text-[12px] font-medium ${
            pinned
              ? 'border-accent bg-accent-soft text-accent'
              : 'border-line text-muted'
          }`}
        >
          {pinned ? '★ Pinned' : '☆ Pin'}
        </button>
      </div>

      {/* Display name override */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label
            htmlFor={`display-name-${food.id}`}
            className="text-muted text-[13px] font-medium"
          >
            Display name
          </label>
          {isRenamed && (
            <button
              type="button"
              onClick={() => {
                setTouchedName(true);
                setDisplayName(originalName);
              }}
              className="text-accent text-[12px] underline underline-offset-4"
            >
              Revert to original
            </button>
          )}
        </div>
        <Field
          id={`display-name-${food.id}`}
          label=""
          value={displayName}
          onChange={(e) => {
            setTouchedName(true);
            setDisplayName(e.target.value);
          }}
          placeholder={originalName}
          maxLength={120}
          autoSelect={false}
        />
        <p className="text-faint text-[11px]">
          Shown everywhere (Add, Today, Search, Foods). Original source name stays searchable
          and macro refreshes never overwrite it.
        </p>
      </div>

      {/* Interactive guided crop editor (works on camera, upload, saved photo, or any candidate) */}
      {cropSession && (
        <GuidedCropEditor
          src={cropSession.src}
          sourceLabel={cropSession.label}
          onCancel={() => setCropSession(null)}
          onCommit={({ croppedDataUrl, cleanupBackground }) => {
            setStagedPhotoDataUrl(croppedDataUrl);
            setStagedOriginalDataUrl(cropSession.originalDataUrl ?? null);
            setStagedCleanupBg(cleanupBackground);
            setSelectedOverride('photo');
            setTouchedIcon(true);
            setCropSession(null);
          }}
        />
      )}

      {/* Icon actions & candidate picker */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted text-[13px] font-medium">Icon</span>
          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleFileChange}
            />
            <button
              type="button"
              onClick={() => setCameraOpen(true)}
              className="border-accent/40 bg-accent-soft text-accent min-h-8 rounded-full border px-3 font-medium"
            >
              Take photo
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="border-line bg-surface text-ink min-h-8 rounded-full border px-3 font-medium"
            >
              Upload
            </button>
            {selectedOverride !== null && (
              <button
                type="button"
                onClick={() => {
                  setTouchedIcon(true);
                  setStagedPhotoDataUrl(null);
                  setStagedOriginalDataUrl(null);
                  setSelectedOverride(null);
                }}
                className="text-muted px-1 underline underline-offset-4"
              >
                Auto
              </button>
            )}
          </div>
        </div>

        {candidates.isPending && (
          <p className="text-faint text-[12px]">Finding pack shots &amp; icon options…</p>
        )}

        {groupedCandidates.length > 0 && (
          <div className="space-y-3">
            {groupedCandidates.map((group) => (
              <div key={group.key} className="space-y-1.5">
                <p className="text-faint text-[11px] font-semibold tracking-wide uppercase">
                  {group.label}
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {group.items.map((c) => {
                    const active =
                      selectedOverride === c.iconOverride ||
                      (selectedOverride === null && Boolean(c.isCurrent));
                    return (
                      <div
                        key={c.id}
                        className={`relative flex flex-col items-center gap-1.5 rounded-xl border p-2 text-center transition-colors ${
                          active
                            ? 'border-accent bg-accent-soft'
                            : 'border-line bg-surface'
                        }`}
                      >
                        {c.isCurrent && (
                          <span className="bg-accent text-surface absolute top-1 left-1 rounded-full px-1.5 py-0.5 text-[9px] leading-none font-semibold">
                            Current
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setTouchedIcon(true);
                            setStagedPhotoDataUrl(null);
                            setStagedOriginalDataUrl(null);
                            setSelectedOverride(c.iconOverride);
                          }}
                          className="flex w-full flex-col items-center gap-1.5"
                        >
                          <span
                            className={`border-line/50 grid size-14 place-items-center overflow-hidden rounded-[12px] border bg-[#FAF8F5] ${
                              c.source === 'generic' ? 'p-1.5' : 'p-1'
                            }`}
                          >
                            <img
                              src={
                                c.source === 'uploaded' && cacheBust
                                  ? `${c.url}?v=${cacheBust}`
                                  : c.url
                              }
                              alt={c.label}
                              loading="lazy"
                              className="size-full object-contain"
                            />
                          </span>
                          <span className="text-ink line-clamp-2 text-[11px] leading-tight">
                            {c.label}
                          </span>
                        </button>
                        <div className="flex flex-wrap items-center justify-center gap-1">
                          {c.warning && (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-medium text-amber-700 dark:text-amber-300">
                              Name match
                            </span>
                          )}
                          {c.croppable && (
                            <button
                              type="button"
                              onClick={() => openCropForCandidate(c)}
                              className="border-line bg-card text-muted active:text-ink rounded-full border px-2 py-0.5 text-[10px] font-medium"
                            >
                              Crop
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Searchable, category-grouped generic icon browser */}
        <button
          type="button"
          onClick={() => setShowAllGenerics((v) => !v)}
          className="text-accent text-[12px] font-medium underline underline-offset-4"
        >
          {showAllGenerics ? 'Hide generic icons' : 'Browse / search all 217 generic icons…'}
        </button>

        {showAllGenerics && (
          <div className="bg-surface border-line space-y-2.5 rounded-2xl border p-2.5">
            <input
              type="search"
              value={genericQuery}
              onChange={(e) => setGenericQuery(e.target.value)}
              placeholder="Search fruit, veggies, Honeycrisp, Hass, seedless…"
              className="border-line bg-card text-ink placeholder:text-faint w-full rounded-xl border px-3 py-2 text-[13px] outline-none"
            />
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setGenericCategory('all')}
                className={`min-h-7 shrink-0 rounded-full border px-2.5 text-[11px] font-medium ${
                  genericCategory === 'all'
                    ? 'border-accent bg-accent text-surface'
                    : 'border-line bg-card text-muted'
                }`}
              >
                All
              </button>
              {GENERIC_ICON_CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setGenericCategory(cat)}
                  className={`min-h-7 shrink-0 rounded-full border px-2.5 text-[11px] font-medium ${
                    genericCategory === cat
                      ? 'border-accent bg-accent text-surface'
                      : 'border-line bg-card text-muted'
                  }`}
                >
                  {GENERIC_ICON_CATEGORY_LABELS[cat]}
                </button>
              ))}
            </div>

            <div className="max-h-64 space-y-3 overflow-y-auto pr-0.5">
              {groupedGenerics ? (
                groupedGenerics.map((grp) => (
                  <div key={grp.category} className="space-y-1.5">
                    <p className="text-faint text-[10px] font-semibold tracking-wide uppercase">
                      {grp.label} ({grp.items.length})
                    </p>
                    <div className="grid grid-cols-4 gap-1.5">
                      {grp.items.map((g) => {
                        const code = `generic:${g.slug}`;
                        const active = selectedOverride === code;
                        return (
                          <button
                            key={g.slug}
                            type="button"
                            onClick={() => {
                              setTouchedIcon(true);
                              setStagedPhotoDataUrl(null);
                              setStagedOriginalDataUrl(null);
                              setSelectedOverride(code);
                            }}
                            className={`flex flex-col items-center gap-1 rounded-lg border p-1.5 text-center ${
                              active ? 'border-accent bg-accent-soft' : 'border-transparent'
                            }`}
                          >
                            <span className="border-line/40 grid size-11 place-items-center overflow-hidden rounded-[10px] border bg-[#FAF8F5] p-1.5">
                              <img
                                src={g.dataUrl}
                                alt={g.label}
                                loading="lazy"
                                className="size-full object-contain"
                              />
                            </span>
                            <span className="text-muted line-clamp-1 text-[10px]">{g.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              ) : filteredGenerics.length === 0 ? (
                <p className="text-faint py-4 text-center text-[12px]">
                  No generic icon matches &ldquo;{genericQuery}&rdquo;.
                </p>
              ) : (
                <div className="grid grid-cols-4 gap-1.5">
                  {filteredGenerics.map((g) => {
                    const code = `generic:${g.slug}`;
                    const active = selectedOverride === code;
                    return (
                      <button
                        key={g.slug}
                        type="button"
                        onClick={() => {
                          setTouchedIcon(true);
                          setStagedPhotoDataUrl(null);
                          setStagedOriginalDataUrl(null);
                          setSelectedOverride(code);
                        }}
                        className={`flex flex-col items-center gap-1 rounded-lg border p-1.5 text-center ${
                          active ? 'border-accent bg-accent-soft' : 'border-transparent'
                        }`}
                      >
                        <span className="border-line/40 grid size-11 place-items-center overflow-hidden rounded-[10px] border bg-[#FAF8F5] p-1.5">
                          <img
                            src={g.dataUrl}
                            alt={g.label}
                            loading="lazy"
                            className="size-full object-contain"
                          />
                        </span>
                        <span className="text-muted line-clamp-1 text-[10px]">{g.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {freshFoodQuery.isError && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-[12px]">
          <span className="text-danger">
            Couldn&apos;t load latest settings — retry before saving.
          </span>
          <button
            type="button"
            onClick={() => void freshFoodQuery.refetch()}
            className="text-accent shrink-0 font-medium underline underline-offset-4"
          >
            Retry
          </button>
        </div>
      )}

      {savePrefs.error instanceof ApiError && (
        <ErrorNote>{savePrefs.error.message}</ErrorNote>
      )}

      <div className="flex gap-2 pt-1">
        <Button
          type="button"
          variant={showCurateNext ? 'ghost' : 'primary'}
          className="flex-1"
          disabled={!hydrated || savePrefs.isPending}
          onClick={() => savePrefs.mutate({ curate: !showCurateNext })}
        >
          {!hydrated ? 'Loading…' : savePrefs.isPending ? 'Saving…' : 'Save'}
        </Button>
        {showCurateNext && (
          <Button
            type="button"
            className="flex-1"
            disabled={!hydrated || savePrefs.isPending}
            onClick={() => savePrefs.mutate({ curate: true })}
          >
            {!hydrated ? 'Loading…' : savePrefs.isPending ? 'Saving…' : 'Save & Next →'}
          </Button>
        )}
      </div>
    </div>
  );
}
