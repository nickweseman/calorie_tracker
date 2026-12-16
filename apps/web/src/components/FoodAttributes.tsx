import {
  ALLERGEN_KEYS,
  ALLERGEN_LABELS,
  allergenState,
  checkAvoidAllergens,
  DIETARY_PREFERENCE_KEYS,
  DIETARY_PREFERENCE_LABELS,
  foodImageUrl,
  foodThumbUrl,
  hasFoodAttributes,
  preferenceState,
  type AllergenKey,
  type FoodAttributes,
} from '@eats/shared';

/** Small food thumbnail for search and list rows; renders nothing when absent. */
export function FoodThumbnail({
  attributes,
  name,
  size = 'sm',
}: {
  attributes?: FoodAttributes | null | undefined;
  name: string;
  size?: 'sm' | 'md';
}) {
  const url = size === 'sm' ? foodThumbUrl(attributes) : foodImageUrl(attributes);
  if (!url) return null;
  const dim = size === 'sm' ? 'size-9 rounded-lg' : 'size-16 rounded-xl';
  return (
    <img
      src={url}
      alt={name}
      loading="lazy"
      className={`${dim} bg-raised border-line/60 shrink-0 border object-cover`}
    />
  );
}

/**
 * Compact badge on food rows when the user configured an avoid-allergens list.
 * Strictly tri-state: confirmed matches warn in red; unknown is shown as
 * unverified rather than silently safe.
 */
export function AvoidAllergenBadge({
  attributes,
  avoidAllergens,
}: {
  attributes?: FoodAttributes | null | undefined;
  avoidAllergens?: readonly AllergenKey[] | undefined;
}) {
  if (!avoidAllergens || avoidAllergens.length === 0) return null;
  const { contains, unknown } = checkAvoidAllergens(attributes, avoidAllergens);
  if (contains.length > 0) {
    return (
      <span className="bg-danger/15 text-danger border-danger/35 inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] leading-none font-medium">
        Contains {contains.map((k) => ALLERGEN_LABELS[k]).join(', ')}
      </span>
    );
  }
  if (unknown.length > 0) {
    return (
      <span className="bg-warn/15 text-warn border-warn/30 inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[10px] leading-none font-medium">
        {unknown.length === 1
          ? `${ALLERGEN_LABELS[unknown[0]!]} unknown`
          : 'Allergens unknown'}
      </span>
    );
  }
  return null;
}

/**
 * Detailed enriched metadata panel (categories, form, tri-state allergens &
 * dietary preferences, FatSecret nutrient content tags) for food detail views.
 */
export function FoodAttributesDetail({
  attributes,
  name,
  avoidAllergens = [],
}: {
  attributes?: FoodAttributes | null | undefined;
  name: string;
  avoidAllergens?: readonly AllergenKey[] | undefined;
}) {
  const showAvoidOnly = !hasFoodAttributes(attributes) && avoidAllergens.length > 0;
  if (!hasFoodAttributes(attributes) && !showAvoidOnly) return null;

  const img = foodImageUrl(attributes);
  const categories = attributes?.categories ?? [];
  const form = attributes?.foodForm ?? null;
  const tags = attributes?.nutrientTags ?? [];
  const hasAllergens = Boolean(
    attributes?.allergens && Object.keys(attributes.allergens).length > 0,
  );
  const hasPrefs = Boolean(
    attributes?.preferences && Object.keys(attributes.preferences).length > 0,
  );
  const avoidCheck =
    avoidAllergens.length > 0 ? checkAvoidAllergens(attributes, avoidAllergens) : null;

  return (
    <div className="border-line/70 bg-surface/60 space-y-2.5 rounded-xl border p-3 text-xs">
      {(img || categories.length > 0 || form) && (
        <div className="flex items-start gap-3">
          {img && <FoodThumbnail attributes={attributes} name={name} size="md" />}
          <div className="min-w-0 flex-1 space-y-1">
            {categories.length > 0 && (
              <p className="text-muted text-[12px] leading-snug">
                {categories.join(' › ')}
              </p>
            )}
            {form && (
              <span className="bg-raised border-line text-faint inline-block rounded-full border px-2 py-0.5 text-[11px] capitalize">
                {form}
              </span>
            )}
          </div>
        </div>
      )}

      {avoidCheck && (avoidCheck.contains.length > 0 || avoidCheck.unknown.length > 0) && (
        <div
          className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
            avoidCheck.contains.length > 0
              ? 'bg-danger/10 border-danger/35 text-danger'
              : 'bg-warn/10 border-warn/30 text-warn'
          }`}
        >
          {avoidCheck.contains.length > 0 ? (
            <span>
              <strong>Allergen warning:</strong> Contains{' '}
              {avoidCheck.contains.map((k) => ALLERGEN_LABELS[k]).join(', ')}.
            </span>
          ) : (
            <span>
              <strong>Allergen status unknown:</strong>{' '}
              {avoidCheck.unknown.map((k) => ALLERGEN_LABELS[k]).join(', ')} not verified —
              check the package label.
            </span>
          )}
        </div>
      )}

      {hasAllergens && (
        <div className="space-y-1">
          <p className="text-faint text-[11px] font-medium">Allergens</p>
          <div className="flex flex-wrap gap-1">
            {ALLERGEN_KEYS.map((key) => {
              const state = allergenState(attributes, key);
              const pill =
                state === 'yes'
                  ? 'bg-danger/15 text-danger border-danger/35'
                  : state === 'no'
                    ? 'bg-lean/15 text-lean border-lean/30'
                    : 'bg-raised text-faint border-line';
              const suffix = state === 'yes' ? '' : state === 'no' ? ' free' : ' ?';
              return (
                <span
                  key={key}
                  className={`rounded-full border px-2 py-0.5 text-[11px] leading-none ${pill}`}
                  title={
                    state === 'yes'
                      ? `Contains ${ALLERGEN_LABELS[key]}`
                      : state === 'no'
                        ? `Free of ${ALLERGEN_LABELS[key]}`
                        : `${ALLERGEN_LABELS[key]} status unknown`
                  }
                >
                  {ALLERGEN_LABELS[key]}
                  {suffix}
                </span>
              );
            })}
          </div>
        </div>
      )}

      {hasPrefs && (
        <div className="flex flex-wrap gap-1.5">
          {DIETARY_PREFERENCE_KEYS.map((key) => {
            const state = preferenceState(attributes, key);
            const label =
              state === 'yes'
                ? DIETARY_PREFERENCE_LABELS[key]
                : state === 'no'
                  ? `Not ${DIETARY_PREFERENCE_LABELS[key].toLowerCase()}`
                  : `${DIETARY_PREFERENCE_LABELS[key]}: unknown`;
            const pill =
              state === 'yes'
                ? 'bg-lean/15 text-lean border-lean/30'
                : 'bg-raised text-faint border-line';
            return (
              <span
                key={key}
                className={`rounded-full border px-2 py-0.5 text-[11px] leading-none ${pill}`}
              >
                {label}
              </span>
            );
          })}
        </div>
      )}

      {tags.length > 0 && (
        <div className="space-y-1">
          <p className="text-faint text-[11px]">FatSecret tags</p>
          <div className="flex flex-wrap gap-1">
            {tags.map((tag) => (
              <span
                key={tag}
                className="bg-raised border-line text-muted rounded-full border px-2 py-0.5 text-[11px] leading-none"
              >
                {tag}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
