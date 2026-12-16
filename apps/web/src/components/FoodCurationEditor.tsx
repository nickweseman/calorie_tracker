import {
  CURATED_GENERIC_ICONS,
  type FoodResponse,
} from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api.ts';
import { keys } from '../lib/queries.ts';
import { FoodIcon } from './FoodIcon.tsx';
import { Button, ErrorNote, Field } from './ui.tsx';

/**
 * Per-food manual curation editor (Phase 14 WS3):
 *  - Display-name override (works on FatSecret/USDA/OFF/custom; original retained & revertible)
 *  - Pin/unpin staple toggle
 *  - Icon candidate picker (all sources + curated generics)
 *  - Photo upload with interactive zoom/pan crop + live 56x56 row preview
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
  const [showAllGenerics, setShowAllGenerics] = useState(false);
  const [cacheBust, setCacheBust] = useState<number>(0);

  // Interactive crop/zoom state for uploaded photo.
  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Reset form when switching to a different food.
  useEffect(() => {
    setDisplayName(food.name);
    setPinned(food.pinnedOrder !== null && food.pinnedOrder !== undefined);
    setSelectedOverride(food.iconOverride ?? null);
    setTouchedName(false);
    setTouchedPin(false);
    setTouchedIcon(false);
    setStagedPhotoDataUrl(null);
    setShowAllGenerics(false);
    setCropSrc(null);
    setZoom(1);
    setOffsetX(0);
    setOffsetY(0);
    setUploadError(null);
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
      }
      if (opts.curate) {
        body.curated = true;
      }
      return api.updateFoodPrefs(food.id, body);
    },
    onSuccess: (updated, opts) => {
      setStagedPhotoDataUrl(null);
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
    setUploadError(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCropSrc(reader.result);
        setZoom(1);
        setOffsetX(0);
        setOffsetY(0);
      }
    };
    reader.readAsDataURL(file);
  };

  const commitCropUpload = async () => {
    if (!cropSrc) return;
    setUploading(true);
    setUploadError(null);
    try {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Could not decode image'));
        img.src = cropSrc;
      });
      const size = 180;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      ctx.fillStyle = '#FAF8F5';
      ctx.fillRect(0, 0, size, size);

      // Contain-fit base scale, then apply user zoom + pan.
      const baseScale = Math.min(size / img.width, size / img.height);
      const drawW = img.width * baseScale * zoom;
      const drawH = img.height * baseScale * zoom;
      const dx = (size - drawW) / 2 + (offsetX / 100) * (size * 0.5);
      const dy = (size - drawH) / 2 + (offsetY / 100) * (size * 0.5);
      ctx.filter = 'contrast(1.04) saturate(1.06)';
      ctx.drawImage(img, dx, dy, drawW, drawH);

      const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
      // Stage locally until Save so cancelling the editor never mutates server state.
      setStagedPhotoDataUrl(dataUrl);
      setSelectedOverride('photo');
      setTouchedIcon(true);
      setCropSrc(null);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Crop failed');
    } finally {
      setUploading(false);
    }
  };

  const originalName = sourceFood.originalName ?? sourceFood.name;
  const isRenamed = displayName.trim() !== '' && displayName.trim() !== originalName;

  return (
    <div className="space-y-4">
      {/* Live preview at actual row size (56x56) + Today size (48x48) */}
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

      {/* Interactive photo upload + crop/zoom */}
      {cropSrc && (
        <div className="border-accent/40 bg-surface space-y-3 rounded-2xl border p-3">
          <div className="flex items-center gap-3">
            <div className="border-line relative size-14 shrink-0 overflow-hidden rounded-[12px] border bg-[#FAF8F5]">
              <img
                src={cropSrc}
                alt="Crop preview"
                className="size-full object-contain"
                style={{
                  transform: `translate(${offsetX * 0.5}%, ${offsetY * 0.5}%) scale(${zoom})`,
                }}
              />
            </div>
            <div className="min-w-0 flex-1 text-[12px]">
              <p className="text-ink font-medium">Live 56×56 row preview</p>
              <p className="text-faint">Zoom & center the product on the light tile.</p>
            </div>
          </div>

          <div className="space-y-2 text-[12px]">
            <label className="flex items-center gap-2">
              <span className="text-muted w-12">Zoom</span>
              <input
                type="range"
                min={0.5}
                max={2.5}
                step={0.05}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                className="accent-accent flex-1"
              />
              <span className="nums text-faint w-10 text-right">{zoom.toFixed(1)}×</span>
            </label>
            <label className="flex items-center gap-2">
              <span className="text-muted w-12">Left/Rt</span>
              <input
                type="range"
                min={-60}
                max={60}
                step={2}
                value={offsetX}
                onChange={(e) => setOffsetX(Number(e.target.value))}
                className="accent-accent flex-1"
              />
            </label>
            <label className="flex items-center gap-2">
              <span className="text-muted w-12">Up/Dn</span>
              <input
                type="range"
                min={-60}
                max={60}
                step={2}
                value={offsetY}
                onChange={(e) => setOffsetY(Number(e.target.value))}
                className="accent-accent flex-1"
              />
            </label>
          </div>

          {uploadError && <ErrorNote>{uploadError}</ErrorNote>}

          <div className="flex gap-2">
            <Button
              type="button"
              variant="ghost"
              className="flex-1"
              disabled={uploading}
              onClick={() => setCropSrc(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              className="flex-1"
              disabled={uploading}
              onClick={() => void commitCropUpload()}
            >
              {uploading ? 'Uploading…' : 'Use cropped photo'}
            </Button>
          </div>
        </div>
      )}

      {/* Icon candidates from all sources */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted text-[13px] font-medium">Icon</span>
          <div className="flex items-center gap-3 text-[12px]">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleFileChange}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="text-accent font-medium underline underline-offset-4"
            >
              Upload photo
            </button>
            {selectedOverride !== null && (
              <button
                type="button"
                onClick={() => {
                  setTouchedIcon(true);
                  setStagedPhotoDataUrl(null);
                  setSelectedOverride(null);
                }}
                className="text-muted underline underline-offset-4"
              >
                Auto
              </button>
            )}
          </div>
        </div>

        {candidates.isPending && (
          <p className="text-faint text-[12px]">Loading icon candidates…</p>
        )}

        {candidates.data && (
          <div className="grid grid-cols-3 gap-2">
            {candidates.data.candidates.map((c) => {
              const active = selectedOverride === c.iconOverride;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setTouchedIcon(true);
                    setStagedPhotoDataUrl(null);
                    setSelectedOverride(c.iconOverride);
                  }}
                  className={`flex flex-col items-center gap-1.5 rounded-xl border p-2 text-center transition-colors ${
                    active
                      ? 'border-accent bg-accent-soft'
                      : 'border-line bg-surface active:bg-raised'
                  }`}
                >
                  <span className="border-line/50 grid size-14 place-items-center overflow-hidden rounded-[12px] border bg-[#FAF8F5] p-1">
                    <img
                      src={c.url}
                      alt={c.label}
                      className="size-full object-contain"
                    />
                  </span>
                  <span className="text-ink line-clamp-2 text-[11px] leading-tight">
                    {c.label}
                  </span>
                  {c.warning && (
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                      Name match
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        <button
          type="button"
          onClick={() => setShowAllGenerics((v) => !v)}
          className="text-muted text-[12px] underline underline-offset-4"
        >
          {showAllGenerics ? 'Hide generic icons' : 'Browse all generic icons…'}
        </button>

        {showAllGenerics && (
          <div className="bg-surface border-line grid max-h-52 grid-cols-4 gap-1.5 overflow-y-auto rounded-xl border p-2">
            {CURATED_GENERIC_ICONS.map((g) => {
              const code = `generic:${g.slug}`;
              const active = selectedOverride === code;
              return (
                <button
                  key={g.slug}
                  type="button"
                  onClick={() => {
                    setTouchedIcon(true);
                    setStagedPhotoDataUrl(null);
                    setSelectedOverride(code);
                  }}
                  className={`flex flex-col items-center gap-1 rounded-lg border p-1.5 text-center ${
                    active ? 'border-accent bg-accent-soft' : 'border-transparent'
                  }`}
                >
                  <img
                    src={g.dataUrl}
                    alt={g.label}
                    className="size-11 rounded-[10px] object-contain"
                  />
                  <span className="text-muted line-clamp-1 text-[10px]">{g.label}</span>
                </button>
              );
            })}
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
