import type { FoodSource } from '@eats/shared';

/**
 * Official FatSecret Platform API HTML Attribution Snippet (unmodified, per
 * https://platform.fatsecret.com/attribution and Terms of Use Clause 1.3):
 *   <a href="https://platform.fatsecret.com">Powered by fatsecret Platform API</a>
 * Styling is applied on the wrapper element so the anchor HTML stays exact.
 */
export function SourceCredit({ source }: { source: FoodSource }) {
  if (source === 'fatsecret')
    return (
      <p className="text-faint text-[11px] [&_a]:underline [&_a]:decoration-dotted [&_a]:underline-offset-2">
        <a href="https://platform.fatsecret.com">Powered by fatsecret Platform API</a>
      </p>
    );
  if (source === 'usda')
    return <p className="text-faint text-[11px]">Data: USDA FoodData Central</p>;
  return null;
}
