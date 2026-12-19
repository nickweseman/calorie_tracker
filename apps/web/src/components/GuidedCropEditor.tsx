import { useEffect, useRef, useState } from 'react';
import { Button, ErrorNote } from './ui.tsx';

/**
 * Interactive pinch / drag / zoom + rotate 90° guided crop editor (Phase 15 WS2).
 * Works on ANY photo source (new camera photo, library upload, already-saved photo,
 * or any candidate photo proxied through `/api/foods/icon-proxy`).
 *
 * Shows live previews at actual 56x56 row size AND 48x48 Today size on both
 * light and dark row backgrounds.
 */
export function GuidedCropEditor({
  src,
  sourceLabel,
  onCancel,
  onCommit,
}: {
  src: string;
  sourceLabel?: string;
  onCancel: () => void;
  onCommit: (result: {
    croppedDataUrl: string;
    cleanupBackground: boolean;
  }) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{ dist: number; zoom: number } | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  const [zoom, setZoom] = useState(1);
  const [offsetX, setOffsetX] = useState(0); // percentage of crop box (-100..100)
  const [offsetY, setOffsetY] = useState(0);
  const [rotation, setRotation] = useState<0 | 90 | 180 | 270>(0);
  const [cleanupBg, setCleanupBg] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setZoom(1);
    setOffsetX(0);
    setOffsetY(0);
    setRotation(0);
    setError(null);
    // Scroll cropper into view above the fixed tab bar so Cancel/Save are visible.
    containerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [src]);

  const clampZoom = (z: number) => Math.max(0.5, Math.min(4, z));
  const clampOffset = (v: number) => Math.max(-100, Math.min(100, v));

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointersRef.current.size === 1) {
      dragStartRef.current = { x: e.clientX, y: e.clientY, ox: offsetX, oy: offsetY };
      pinchStartRef.current = null;
    } else if (pointersRef.current.size === 2) {
      const pts = [...pointersRef.current.values()];
      const dist = Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
      pinchStartRef.current = { dist: Math.max(1, dist), zoom };
      dragStartRef.current = null;
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const pts = [...pointersRef.current.values()];
      const dist = Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
      const scale = dist / pinchStartRef.current.dist;
      setZoom(clampZoom(pinchStartRef.current.zoom * scale));
      return;
    }

    if (pointersRef.current.size === 1 && dragStartRef.current && boxRef.current) {
      const boxW = Math.max(1, boxRef.current.clientWidth);
      const dxPct = ((e.clientX - dragStartRef.current.x) / boxW) * 100;
      const dyPct = ((e.clientY - dragStartRef.current.y) / boxW) * 100;
      setOffsetX(clampOffset(dragStartRef.current.ox + dxPct));
      setOffsetY(clampOffset(dragStartRef.current.oy + dyPct));
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchStartRef.current = null;
    if (pointersRef.current.size === 1) {
      const remaining = [...pointersRef.current.values()][0]!;
      dragStartRef.current = { x: remaining.x, y: remaining.y, ox: offsetX, oy: offsetY };
    } else {
      dragStartRef.current = null;
    }
  };

  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const delta = -e.deltaY * 0.002;
    setZoom((z) => clampZoom(z + delta));
  };

  const rotate90 = () => {
    setRotation((r) => (((r + 90) % 360) as 0 | 90 | 180 | 270));
  };

  const reset = () => {
    setZoom(1);
    setOffsetX(0);
    setOffsetY(0);
    setRotation(0);
  };

  const transformCss = `translate(${offsetX}%, ${offsetY}%) scale(${zoom}) rotate(${rotation}deg)`;

  const commit = async () => {
    setWorking(true);
    setError(null);
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Could not load image for cropping.'));
        img.src = src;
      });

      const outSize = 360;
      const canvas = document.createElement('canvas');
      canvas.width = outSize;
      canvas.height = outSize;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable.');

      ctx.fillStyle = '#CBD5E1';
      ctx.fillRect(0, 0, outSize, outSize);

      // Contain-fit base dimensions (matching CSS object-contain in the square sample box)
      const baseScale = Math.min(outSize / img.width, outSize / img.height);
      const drawW = img.width * baseScale;
      const drawH = img.height * baseScale;

      ctx.save();
      ctx.translate(
        outSize / 2 + (offsetX / 100) * outSize,
        outSize / 2 + (offsetY / 100) * outSize,
      );
      ctx.scale(zoom, zoom);
      ctx.rotate((rotation * Math.PI) / 180);
      ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
      ctx.restore();

      const croppedDataUrl = canvas.toDataURL('image/jpeg', 0.9);
      onCommit({ croppedDataUrl, cleanupBackground: cleanupBg });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Crop failed.');
    } finally {
      setWorking(false);
    }
  };

  return (
    <div
      ref={containerRef}
      className="border-accent/40 bg-surface scroll-mb-28 space-y-3 rounded-2xl border p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-ink text-[13px] font-semibold">Crop &amp; frame icon</p>
          {sourceLabel && (
            <p className="text-faint truncate text-[11px]">{sourceLabel}</p>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={rotate90}
            className="border-line text-ink bg-card min-h-8 rounded-lg border px-2.5 text-[12px] font-medium"
          >
            ↻ 90°
          </button>
          <button
            type="button"
            onClick={reset}
            className="border-line text-muted bg-card min-h-8 rounded-lg border px-2.5 text-[12px]"
          >
            Reset
          </button>
        </div>
      </div>

      {/* Interactive pinch / drag / zoom sample box */}
      <div
        ref={boxRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
        className="border-line relative mx-auto aspect-square w-full max-w-[210px] touch-none overflow-hidden rounded-2xl border bg-[#CBD5E1] select-none sm:max-w-[260px]"
      >
        <img
          src={src}
          alt="Crop sample"
          draggable={false}
          className="pointer-events-none size-full object-contain"
          style={{ transform: transformCss }}
        />
        {/* Subtle inner margin guide showing where normalized subject sits */}
        <div className="pointer-events-none absolute inset-3 rounded-xl border border-dashed border-black/15" />
      </div>
      <p className="text-faint text-center text-[11px]">
        Pinch to zoom · drag to position · tap ↻ 90° to rotate
      </p>

      {/* Accessible zoom slider alongside pinch gesture */}
      <label className="flex items-center gap-2 text-[12px]">
        <span className="text-muted w-11">Zoom</span>
        <input
          type="range"
          min={0.5}
          max={4}
          step={0.05}
          value={zoom}
          onChange={(e) => setZoom(Number(e.target.value))}
          className="accent-accent flex-1"
        />
        <span className="nums text-faint w-10 text-right">{zoom.toFixed(1)}×</span>
      </label>

      {/* Live previews at actual 56px row size & 48px Today size on light & dark rows */}
      <div className="grid grid-cols-2 gap-2">
        <div className="flex items-center gap-2.5 rounded-xl border border-stone-200 bg-white p-2 text-stone-900">
          <span className="relative size-14 shrink-0 overflow-hidden rounded-[12px] border border-black/20 bg-[#CBD5E1] shadow-[inset_0_1px_2px_rgba(0,0,0,0.12)]">
            <img
              src={src}
              alt=""
              className="size-full object-contain"
              style={{ transform: transformCss }}
            />
          </span>
          <div className="min-w-0">
            <p className="truncate text-[11px] font-medium">56px row</p>
            <p className="text-[10px] text-stone-500">Light bg</p>
          </div>
        </div>
        <div className="flex items-center gap-2.5 rounded-xl border border-stone-700 bg-stone-900 p-2 text-stone-100">
          <span className="relative size-12 shrink-0 overflow-hidden rounded-[10px] border border-black/20 bg-[#CBD5E1] shadow-[inset_0_1px_2px_rgba(0,0,0,0.12)]">
            <img
              src={src}
              alt=""
              className="size-full object-contain"
              style={{ transform: transformCss }}
            />
          </span>
          <div className="min-w-0">
            <p className="truncate text-[11px] font-medium">48px Today</p>
            <p className="text-[10px] text-stone-400">Dark bg</p>
          </div>
        </div>
      </div>

      <label className="flex items-center gap-2 text-[12px]">
        <input
          type="checkbox"
          checked={cleanupBg}
          onChange={(e) => setCleanupBg(e.target.checked)}
          className="accent-accent size-4 rounded"
        />
        <span className="text-muted">Auto-clean plain background to tile color on save</span>
      </label>

      {error && <ErrorNote>{error}</ErrorNote>}

      <div className="flex gap-2">
        <Button
          type="button"
          variant="ghost"
          className="flex-1"
          disabled={working}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          type="button"
          className="flex-1"
          disabled={working}
          onClick={() => void commit()}
        >
          {working ? 'Applying…' : 'Use cropped photo'}
        </Button>
      </div>
    </div>
  );
}
