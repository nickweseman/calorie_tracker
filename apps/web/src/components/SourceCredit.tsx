import type { FoodSource } from '@eats/shared';

/**
 * Where a food's numbers come from, said small. FatSecret's Basic tier
 * requires visible attribution wherever its data is listed or shown, with a
 * link back; USDA asks for none but deserves the credit.
 */
export function SourceCredit({ source }: { source: FoodSource }) {
  if (source === 'fatsecret')
    return (
      <p className="text-faint text-[11px]">
        <a
          href="https://www.fatsecret.com"
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-2"
        >
          Powered by fatsecret
        </a>
      </p>
    );
  if (source === 'usda')
    return <p className="text-faint text-[11px]">Data: USDA FoodData Central</p>;
  return null;
}
