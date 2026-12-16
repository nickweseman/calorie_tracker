import {
  foodThumbUrl,
  inferFoodIconCategory,
  type FoodAttributes,
  type FoodIconCategory,
} from '@eats/shared';
import { useState } from 'react';

const CATEGORY_COLORS: Record<FoodIconCategory, string> = {
  poultry: 'bg-amber-500/15 text-amber-400',
  meat: 'bg-rose-500/15 text-rose-400',
  seafood: 'bg-sky-500/15 text-sky-400',
  egg: 'bg-yellow-500/15 text-yellow-400',
  dairy: 'bg-blue-400/15 text-blue-300',
  fruit: 'bg-emerald-500/15 text-emerald-400',
  vegetable: 'bg-green-500/15 text-green-400',
  grain: 'bg-orange-400/15 text-orange-300',
  bread: 'bg-amber-600/15 text-amber-300',
  nut: 'bg-yellow-600/15 text-yellow-300',
  sweet: 'bg-pink-500/15 text-pink-400',
  drink: 'bg-cyan-500/15 text-cyan-400',
  condiment: 'bg-lime-500/15 text-lime-400',
  meal: 'bg-violet-500/15 text-violet-400',
  other: 'bg-raised text-muted',
};

function CategoryGlyph({ category, className }: { category: FoodIconCategory; className?: string }) {
  const props = {
    viewBox: '0 0 24 24',
    className: className ?? 'size-5',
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
 * Layered food icon (Phase 13 WS1):
 *   1. User-uploaded photo (`/api/foods/:id/photo` when `hasPhoto` is true)
 *   2. FatSecret / Open Food Facts thumbnail (`attributes.images`)
 *   3. Clean SVG category glyph (NEVER blank)
 */
export function FoodIcon({
  foodId,
  hasPhoto,
  attributes,
  name,
  brand,
  size = 'sm',
}: {
  foodId?: string | null;
  hasPhoto?: boolean;
  attributes?: FoodAttributes | null | undefined;
  name: string;
  brand?: string | null;
  size?: 'xs' | 'sm' | 'md';
}) {
  const [failedUploaded, setFailedUploaded] = useState(false);
  const [failedRemote, setFailedRemote] = useState(false);

  const dim =
    size === 'xs'
      ? 'size-8 rounded-lg'
      : size === 'sm'
        ? 'size-10 rounded-xl'
        : 'size-14 rounded-2xl';
  const glyphSize = size === 'xs' ? 'size-4' : size === 'sm' ? 'size-5' : 'size-7';

  const uploadedUrl = hasPhoto && foodId && !failedUploaded ? `/api/foods/${foodId}/photo` : null;
  const remoteUrl = !failedRemote ? foodThumbUrl(attributes) : null;

  if (uploadedUrl) {
    return (
      <img
        src={uploadedUrl}
        alt={name}
        loading="lazy"
        onError={() => setFailedUploaded(true)}
        className={`${dim} bg-raised border-line/60 shrink-0 border object-cover`}
      />
    );
  }

  if (remoteUrl) {
    return (
      <img
        src={remoteUrl}
        alt={name}
        loading="lazy"
        onError={() => setFailedRemote(true)}
        className={`${dim} bg-raised border-line/60 shrink-0 border object-cover`}
      />
    );
  }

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
