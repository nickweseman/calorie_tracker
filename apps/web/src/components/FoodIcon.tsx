import {
  foodBestImageUrl,
  getCuratedGenericIcon,
  inferFoodIconCategory,
  isGenericFood,
  matchCuratedGenericIcon,
  type FoodAttributes,
  type FoodIconCategory,
} from '@eats/shared';
import { useEffect, useState } from 'react';

/** Category glyph icon tints rendered on the same #FAF8F5 light tile as photos & generics (Phase 15 WS3). */
const CATEGORY_COLORS: Record<FoodIconCategory, string> = {
  poultry: 'text-amber-700',
  meat: 'text-rose-700',
  seafood: 'text-sky-700',
  egg: 'text-amber-600',
  dairy: 'text-blue-600',
  fruit: 'text-emerald-600',
  vegetable: 'text-green-700',
  grain: 'text-orange-700',
  bread: 'text-amber-800',
  nut: 'text-yellow-800',
  sweet: 'text-pink-600',
  drink: 'text-cyan-700',
  condiment: 'text-lime-700',
  meal: 'text-violet-700',
  other: 'text-stone-500',
};

function CategoryGlyph({
  category,
  className,
}: {
  category: FoodIconCategory;
  className?: string;
}) {
  const props = {
    viewBox: '0 0 24 24',
    className: className ?? 'size-6',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.75',
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
  };
  switch (category) {
    case 'poultry':
      return (
        <svg {...props}>
          <path d="M15.5 4.5a5 5 0 0 1 4 8.5l-4.5 4.5a3 3 0 0 1-4.2 0l-1.3-1.3-2.5 2.5a1.5 1.5 0 1 1-2.1-2.1l2.5-2.5-1.3-1.3a3 3 0 0 1 0-4.2L10.5 4a5 5 0 0 1 5 .5Z" />
        </svg>
      );
    case 'meat':
      return (
        <svg {...props}>
          <path d="M19.5 12c0 4.2-3.8 7-8.5 7-3.5 0-6.5-1.6-6.5-4.5 0-2 1.5-3.4 2.8-4.7C8.8 8.3 10.5 5 14 5c3.2 0 5.5 3 5.5 7Z" />
          <circle cx="13.5" cy="11.5" r="2" />
        </svg>
      );
    case 'seafood':
      return (
        <svg {...props}>
          <path d="M3 12s3.5-5 9.5-5c3.5 0 6.5 2 8.5 5-2 3-5 5-8.5 5C6.5 17 3 12 3 12Z" />
          <path d="M3 12 1 9v6l2-3Z" />
          <circle cx="16.5" cy="11.5" r="1" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'egg':
      return (
        <svg {...props}>
          <path d="M12 3.5c3.5 0 6.5 5.2 6.5 9.5a6.5 6.5 0 0 1-13 0c0-4.3 3-9.5 6.5-9.5Z" />
          <circle cx="12" cy="14" r="2.2" />
        </svg>
      );
    case 'dairy':
      return (
        <svg {...props}>
          <path d="M8 3h8l1 4v12a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V7l1-4Z" />
          <path d="M7 11h10" />
        </svg>
      );
    case 'fruit':
      return (
        <svg {...props}>
          <path d="M12 6.5c-3.5-1-6.5 1.8-6.5 5.8 0 4.2 2.8 7.7 5 7.7 1 0 1.2-.5 1.5-.5s.5.5 1.5.5c2.2 0 5-3.5 5-7.7 0-4-3-6.8-6.5-5.8Z" />
          <path d="M12 6.5c0-1.8 1.2-3 2.8-3" />
        </svg>
      );
    case 'vegetable':
      return (
        <svg {...props}>
          <path d="M12 20V11" />
          <path d="M12 11c-4.5 0-7-2.5-7-5.5 3.5 0 6 1.5 7 5.5Z" />
          <path d="M12 11c4.5 0 7-2.5 7-5.5-3.5 0-6 1.5-7 5.5Z" />
        </svg>
      );
    case 'bread':
      return (
        <svg {...props}>
          <path d="M5 10a4 4 0 0 1 1-7.8h12a4 4 0 0 1 1 7.8V19a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-9Z" />
          <path d="M9 9v6M15 9v6" />
        </svg>
      );
    case 'grain':
      return (
        <svg {...props}>
          <path d="M4 13h16a8 8 0 0 1-16 0Z" />
          <path d="M7 10c1-2.5 3-3.5 5-3.5s4 1 5 3.5" />
        </svg>
      );
    case 'nut':
      return (
        <svg {...props}>
          <path d="M12 4c3.5 0 6 3 6 7 0 4.5-2.5 8.5-6 9-3.5-.5-6-4.5-6-9 0-4 2.5-7 6-7Z" />
          <path d="M12 4v16" />
        </svg>
      );
    case 'drink':
      return (
        <svg {...props}>
          <path d="M6 4h12l-1.5 15a2 2 0 0 1-2 1.8h-5a2 2 0 0 1-2-1.8L6 4Z" />
          <path d="M6.8 10h10.4" />
        </svg>
      );
    case 'sweet':
      return (
        <svg {...props}>
          <path d="M4 14h16v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-5Z" />
          <path d="M6 14a6 6 0 0 1 12 0" />
          <path d="M12 5v3" />
        </svg>
      );
    case 'condiment':
      return (
        <svg {...props}>
          <path d="M10 3h4v3l2 2v11a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V8l2-2V3Z" />
          <path d="M8 13h8" />
        </svg>
      );
    case 'meal':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="8" />
          <circle cx="12" cy="12" r="4.5" />
        </svg>
      );
    default:
      return (
        <svg {...props}>
          <path d="M7 3v8M5 3v4a2 2 0 0 0 4 0V3M7 11v10M17 3v18M17 3c2 1.5 3 4 3 7h-3" />
        </svg>
      );
  }
}

/**
 * Layered food icon (Phase 14 WS3 & WS4):
 *  1. Manual iconOverride ('photo' | 'generic:<slug>' | 'url:<url>')
 *  2. Local cached/uploaded photo (`/api/foods/:id/photo`)
 *  3. Source thumbnail (`attributes.images`)
 *  4. Curated generic stock-style illustration (`matchCuratedGenericIcon`)
 *  5. Clean SVG category glyph (NEVER blank)
 *
 * Presentation (WS4):
 *  - Add/recents/search/Foods (`size="sm"`): 56x56 px (12 px radius)
 *  - Today meal cards (`size="xs"`): 48x48 px (10 px radius)
 *  - Contain-on-light-tile (`#FAF8F5`) so whole packages stay visible and centered,
 *    with mild contrast/saturation polish.
 */
export function FoodIcon({
  foodId,
  hasPhoto,
  hasManualPhoto,
  photoVersion,
  barcode,
  iconOverride,
  attributes,
  name,
  brand,
  size = 'sm',
  cacheBust,
}: {
  foodId?: string | null;
  hasPhoto?: boolean;
  hasManualPhoto?: boolean;
  photoVersion?: number | undefined;
  barcode?: string | null;
  iconOverride?: string | null;
  attributes?: FoodAttributes | null | undefined;
  name: string;
  brand?: string | null;
  size?: 'xxs' | 'xs' | 'sm' | 'md' | 'lg';
  cacheBust?: string | number;
}) {
  const [failedUploaded, setFailedUploaded] = useState(false);
  const [failedRemote, setFailedRemote] = useState(false);

  useEffect(() => {
    setFailedUploaded(false);
    setFailedRemote(false);
  }, [foodId, iconOverride, hasPhoto, photoVersion, cacheBust]);

  const dim =
    size === 'xxs'
      ? 'size-9 rounded-[8px]' // 36x36 compact planned meal cards
      : size === 'xs'
        ? 'size-12 rounded-[10px]' // 48x48 Today meal cards
        : size === 'sm'
          ? 'size-14 rounded-[12px]' // 56x56 Add/recents/search/Foods
          : size === 'md'
            ? 'size-16 rounded-[14px]'
            : 'size-20 rounded-2xl';
  const glyphSize =
    size === 'xxs'
      ? 'size-6' // 24px in 36px (67%)
      : size === 'xs'
        ? 'size-8' // 32px in 48px (67%)
        : size === 'sm'
          ? 'size-[38px]' // 38px in 56px (68%)
          : size === 'md'
            ? 'size-11' // 44px in 64px (69%)
            : 'size-14'; // 56px in 80px (70%)
  const tilePadding = 'p-0.5';
  const genericPadding = size === 'xxs' ? 'p-0.5' : 'p-1';

  // 3x the largest tile that shares it, so every size up to 64px reuses one
  // cached file and still looks sharp on a phone.
  const photoWidth = size === 'lg' ? 240 : 192;
  const effectiveVersion = cacheBust ?? photoVersion;
  const photoUrl =
    foodId && !failedUploaded
      ? `/api/foods/${foodId}/photo?w=${photoWidth}${effectiveVersion ? `&v=${effectiveVersion}` : ''}`
      : null;

  const tileSurface =
    'border border-black/20 bg-[#CBD5E1] shadow-[inset_0_1px_2px_rgba(0,0,0,0.12)]';
  const genericImgClass =
    'pointer-events-none size-full object-contain drop-shadow-[0_0.5px_1px_rgba(0,0,0,0.52)] drop-shadow-[0_1px_2px_rgba(0,0,0,0.28)]';

  // 1. Explicit manual override wins everywhere.
  if (iconOverride) {
    if (iconOverride.startsWith('generic:')) {
      const generic = getCuratedGenericIcon(iconOverride.slice(8));
      if (generic) {
        return (
          <span
            className={`${dim} ${tileSurface} ${genericPadding} grid shrink-0 place-items-center overflow-hidden`}
          >
            <img
              draggable={false}
              src={generic.dataUrl}
              alt={name}
              className={genericImgClass}
            />
          </span>
        );
      }
    } else if (iconOverride === 'photo' && photoUrl) {
      return (
        <span
          className={`${dim} ${tilePadding} ${tileSurface} grid shrink-0 place-items-center overflow-hidden`}
        >
          <img
            draggable={false}
            src={photoUrl}
            alt={name}
            loading="lazy"
            onError={() => setFailedUploaded(true)}
            className="pointer-events-none size-full object-contain contrast-[1.04] saturate-[1.06]"
          />
        </span>
      );
    } else if (iconOverride.startsWith('url:') && !failedRemote) {
      return (
        <span
          className={`${dim} ${tilePadding} ${tileSurface} grid shrink-0 place-items-center overflow-hidden`}
        >
          <img
            draggable={false}
            src={iconOverride.slice(4)}
            alt={name}
            loading="lazy"
            onError={() => setFailedRemote(true)}
            className="pointer-events-none size-full object-contain contrast-[1.04] saturate-[1.06]"
          />
        </span>
      );
    }
  }

  // 2. Manual user photo (uploaded/cropped/explicitly picked) always wins.
  if (hasManualPhoto && photoUrl) {
    return (
      <span
        className={`${dim} ${tilePadding} ${tileSurface} grid shrink-0 place-items-center overflow-hidden`}
      >
        <img
          draggable={false}
          src={photoUrl}
          alt={name}
          loading="lazy"
          onError={() => setFailedUploaded(true)}
          className="pointer-events-none size-full object-contain contrast-[1.04] saturate-[1.06]"
        />
      </span>
    );
  }

  // 3. Generic-vs-photo preference (Phase 15 WS3): for generic unbranded foods
  //    without an exact barcode or manual photo, curated generic beats auto-cached/
  //    search-matched photos consistently across Add, Today, Foods, and Polish.
  const matchedGeneric = matchCuratedGenericIcon(name, brand, attributes);
  if (matchedGeneric && isGenericFood(name, brand) && !barcode) {
    return (
      <span
        className={`${dim} ${tileSurface} ${genericPadding} grid shrink-0 place-items-center overflow-hidden`}
      >
        <img
          draggable={false}
          src={matchedGeneric.dataUrl}
          alt={name}
          className={genericImgClass}
        />
      </span>
    );
  }

  // 4. Auto-cached photo in food_photos (e.g. branded / UPC pack shots).
  if (hasPhoto && photoUrl) {
    return (
      <span
        className={`${dim} ${tilePadding} ${tileSurface} grid shrink-0 place-items-center overflow-hidden`}
      >
        <img
          draggable={false}
          src={photoUrl}
          alt={name}
          loading="lazy"
          onError={() => setFailedUploaded(true)}
          className="pointer-events-none size-full object-contain contrast-[1.04] saturate-[1.06]"
        />
      </span>
    );
  }

  // 5. Remote source thumbnail (FatSecret / OFF — prefer large/medium over thumb).
  const remoteUrl = !failedRemote ? foodBestImageUrl(attributes) : null;
  if (remoteUrl) {
    return (
      <span
        className={`${dim} ${tilePadding} ${tileSurface} grid shrink-0 place-items-center overflow-hidden`}
      >
        <img
          draggable={false}
          src={remoteUrl}
          alt={name}
          loading="lazy"
          onError={() => setFailedRemote(true)}
          className="pointer-events-none size-full object-contain contrast-[1.04] saturate-[1.06]"
        />
      </span>
    );
  }

  // 6. Curated generic flat illustration fallback for branded foods without photos.
  if (matchedGeneric) {
    return (
      <span
        className={`${dim} ${tileSurface} ${genericPadding} grid shrink-0 place-items-center overflow-hidden`}
      >
        <img
          draggable={false}
          src={matchedGeneric.dataUrl}
          alt={name}
          className={genericImgClass}
        />
      </span>
    );
  }

  // 7. Clean SVG category glyph on the same neutral tile (never dark or blank).
  const category = inferFoodIconCategory(name, brand, attributes);
  return (
    <span
      aria-hidden
      className={`${dim} ${CATEGORY_COLORS[category]} ${tileSurface} grid shrink-0 place-items-center`}
    >
      <CategoryGlyph category={category} className={glyphSize} />
    </span>
  );
}
