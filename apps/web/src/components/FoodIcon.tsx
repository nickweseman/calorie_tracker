import {
  foodThumbUrl,
  getCuratedGenericIcon,
  inferFoodIconCategory,
  matchCuratedGenericIcon,
  type FoodAttributes,
  type FoodIconCategory,
} from '@eats/shared';
import { useEffect, useState } from 'react';

const CATEGORY_COLORS: Record<FoodIconCategory, string> = {
  poultry: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  meat: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
  seafood: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
  egg: 'bg-yellow-500/15 text-yellow-600 dark:text-yellow-400',
  dairy: 'bg-blue-400/15 text-blue-600 dark:text-blue-300',
  fruit: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  vegetable: 'bg-green-500/15 text-green-600 dark:text-green-400',
  grain: 'bg-orange-400/15 text-orange-600 dark:text-orange-300',
  bread: 'bg-amber-600/15 text-amber-700 dark:text-amber-300',
  nut: 'bg-yellow-600/15 text-yellow-700 dark:text-yellow-300',
  sweet: 'bg-pink-500/15 text-pink-600 dark:text-pink-400',
  drink: 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400',
  condiment: 'bg-lime-500/15 text-lime-600 dark:text-lime-400',
  meal: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
  other: 'bg-raised text-muted',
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
  iconOverride,
  attributes,
  name,
  brand,
  size = 'sm',
  cacheBust,
}: {
  foodId?: string | null;
  hasPhoto?: boolean;
  iconOverride?: string | null;
  attributes?: FoodAttributes | null | undefined;
  name: string;
  brand?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  cacheBust?: string | number;
}) {
  const [failedUploaded, setFailedUploaded] = useState(false);
  const [failedRemote, setFailedRemote] = useState(false);

  useEffect(() => {
    setFailedUploaded(false);
    setFailedRemote(false);
  }, [foodId, iconOverride, hasPhoto, cacheBust]);

  const dim =
    size === 'xs'
      ? 'size-12 rounded-[10px]' // 48x48 Today meal cards
      : size === 'sm'
        ? 'size-14 rounded-[12px]' // 56x56 Add/recents/search/Foods
        : size === 'md'
          ? 'size-16 rounded-[14px]'
          : 'size-20 rounded-2xl';
  const glyphSize =
    size === 'xs' ? 'size-5' : size === 'sm' ? 'size-6' : size === 'md' ? 'size-7' : 'size-8';
  const tilePadding = size === 'xs' ? 'p-0.5' : 'p-1';

  const photoUrl =
    foodId && !failedUploaded
      ? `/api/foods/${foodId}/photo${cacheBust ? `?v=${cacheBust}` : ''}`
      : null;

  // 1. Explicit manual override wins everywhere.
  if (iconOverride) {
    if (iconOverride.startsWith('generic:')) {
      const generic = getCuratedGenericIcon(iconOverride.slice(8));
      if (generic) {
        return (
          <span
            className={`${dim} border-line/50 grid shrink-0 place-items-center overflow-hidden border bg-[#FAF8F5]`}
          >
            <img
              src={generic.dataUrl}
              alt={name}
              className="size-full object-contain"
            />
          </span>
        );
      }
    } else if (iconOverride === 'photo' && photoUrl) {
      return (
        <span
          className={`${dim} ${tilePadding} border-line/50 grid shrink-0 place-items-center overflow-hidden border bg-[#FAF8F5]`}
        >
          <img
            src={photoUrl}
            alt={name}
            loading="lazy"
            onError={() => setFailedUploaded(true)}
            className="size-full object-contain contrast-[1.04] saturate-[1.06]"
          />
        </span>
      );
    } else if (iconOverride.startsWith('url:') && !failedRemote) {
      return (
        <span
          className={`${dim} ${tilePadding} border-line/50 grid shrink-0 place-items-center overflow-hidden border bg-[#FAF8F5]`}
        >
          <img
            src={iconOverride.slice(4)}
            alt={name}
            loading="lazy"
            onError={() => setFailedRemote(true)}
            className="size-full object-contain contrast-[1.04] saturate-[1.06]"
          />
        </span>
      );
    }
  }

  // 2. Cached or uploaded photo in food_photos.
  if (hasPhoto && photoUrl) {
    return (
      <span
        className={`${dim} ${tilePadding} border-line/50 grid shrink-0 place-items-center overflow-hidden border bg-[#FAF8F5]`}
      >
        <img
          src={photoUrl}
          alt={name}
          loading="lazy"
          onError={() => setFailedUploaded(true)}
          className="size-full object-contain contrast-[1.04] saturate-[1.06]"
        />
      </span>
    );
  }

  // 3. Remote source thumbnail (FatSecret / OFF).
  const remoteUrl = !failedRemote ? foodThumbUrl(attributes) : null;
  if (remoteUrl) {
    return (
      <span
        className={`${dim} ${tilePadding} border-line/50 grid shrink-0 place-items-center overflow-hidden border bg-[#FAF8F5]`}
      >
        <img
          src={remoteUrl}
          alt={name}
          loading="lazy"
          onError={() => setFailedRemote(true)}
          className="size-full object-contain contrast-[1.04] saturate-[1.06]"
        />
      </span>
    );
  }

  // 4. Curated generic stock-style illustration for Nick's staples + obvious generics.
  const generic = matchCuratedGenericIcon(name, brand, attributes);
  if (generic) {
    return (
      <span
        className={`${dim} border-line/50 grid shrink-0 place-items-center overflow-hidden border bg-[#FAF8F5]`}
      >
        <img src={generic.dataUrl} alt={name} className="size-full object-contain" />
      </span>
    );
  }

  // 5. Clean SVG category glyph (never blank).
  const category = inferFoodIconCategory(name, brand, attributes);
  return (
    <span
      aria-hidden
      className={`${dim} ${CATEGORY_COLORS[category]} border-line/40 grid shrink-0 place-items-center border`}
    >
      <CategoryGlyph category={category} className={glyphSize} />
    </span>
  );
}
