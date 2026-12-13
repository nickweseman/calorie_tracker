import { StatusIcon } from './ui.tsx';

/**
 * One food in a list, here and on Foods: one line, name then brand, cut short
 * rather than wrapped so every row is the same height and the list scans
 * straight down. 48px tall, comfortably over the smallest a thumb can hit
 * reliably. Open rows with a rule between them rather than a box each.
 */
export const ROW =
  'press active:bg-raised flex min-h-12 w-full items-center rounded-lg px-1 text-left';

/** "Bregott Arla" on a single line; the brand gives way first. */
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
    <span className="flex min-w-0 items-baseline gap-1.5 text-sm">
      <span className="text-ink truncate">{name}</span>
      {/* Outside the name, so a long one cut short keeps its marks. */}
      {(estimated || shared || hidden || oneOff) && (
        <span className="flex shrink-0 gap-1 self-center">
          {oneOff && <StatusIcon status="oneOff" />}
          {estimated && <StatusIcon status="estimated" />}
          {shared && <StatusIcon status="shared" />}
          {hidden && <StatusIcon status="hidden" />}
        </span>
      )}
      {brand && <span className="text-faint min-w-0 shrink-[2] truncate">{brand}</span>}
    </span>
  );
}
