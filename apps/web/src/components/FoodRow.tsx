import { StatusIcon } from './ui.tsx';

/**
 * One food in a list, here and on Foods: one line, name then brand, cut short
 * rather than wrapped so every row is the same height and the list scans
 * straight down. 48px tall, comfortably over the smallest a thumb can hit
 * reliably. Open rows with a rule between them rather than a box each.
 */
export const ROW =
  'press active:bg-raised flex min-h-12 w-full items-center rounded-lg px-1 py-0.5 text-left';

/** Food name + brand with clean 2-line wrap before truncating. */
export function FoodName({
  name,
  brand,
  estimated = false,
  shared = false,
  hidden = false,
  oneOff = false,
}: {
  name: string;
  brand: string | null;
  estimated?: boolean;
  /** Set where they matter: on Foods, not where you are picking one to eat. */
  shared?: boolean;
  hidden?: boolean;
  oneOff?: boolean;
}) {
  return (
    <span className="block min-w-0 text-[13.5px] leading-snug">
      <span className="line-clamp-2 break-words">
        <span className="text-ink font-medium">{name}</span>
        {(estimated || shared || hidden || oneOff) && (
          <span className="ml-1 inline-flex items-center gap-1 align-middle">
            {oneOff && <StatusIcon status="oneOff" />}
            {estimated && <StatusIcon status="estimated" />}
            {shared && <StatusIcon status="shared" />}
            {hidden && <StatusIcon status="hidden" />}
          </span>
        )}
        {brand && <span className="text-faint ml-1.5 font-normal">{brand}</span>}
      </span>
    </span>
  );
}
