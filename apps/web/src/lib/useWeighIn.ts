import {
  parseWeight,
  pickSlot,
  splitWeights,
  usualAmount,
  type FoodResponse,
} from '@eats/shared';
import { useEffect, useRef, useState } from 'react';

/**
 * Weighing several things in a row: bread, butter, cheese, each read off the
 * scale and remembered, then matched to foods one search at a time.
 *
 * Each weight is a slot. Picking a food fills one -- the active slot, unless
 * the food's usual amount clearly belongs to another open one (pickSlot) --
 * and nothing is logged until every slot has a food and the whole plate is
 * confirmed, so a half-matched plate never lands on the log.
 */

export interface Slot {
  id: string;
  grams: number;
  /** The food it is going to be logged as, once picked. */
  food?: FoodResponse;
}

interface State {
  /** Whatever is still being typed after the last separator. */
  text: string;
  slots: Slot[];
  activeId: string | null;
  /** The active slot was tapped, so the next pick goes there regardless. */
  forced: boolean;
}

const EMPTY: State = { text: '', slots: [], activeId: null, forced: false };

const newId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);

/**
 * Weights not yet matched to a food live in localStorage, per day, so a phone
 * call halfway through dinner does not cost you the numbers you had already
 * read off the scale. Storage can be missing or throw (private windows,
 * cleared site data); this is a convenience, so any failure just means
 * starting empty.
 */
const storageKey = (date: string, slotId?: string) =>
  `eats.weighin.${date}.${slotId ?? 'default'}`;
const PLATE_EXPIRY_MS = 4 * 60 * 60 * 1000;

function load(date: string, slotId?: string): State {
  try {
    const raw = localStorage.getItem(storageKey(date, slotId));
    if (!raw) return EMPTY;
    const saved = JSON.parse(raw) as Partial<State> & { savedAt?: number };
    if (
      typeof saved.savedAt === 'number' &&
      Date.now() - saved.savedAt > PLATE_EXPIRY_MS
    ) {
      localStorage.removeItem(storageKey(date, slotId));
      return EMPTY;
    }
    return {
      ...EMPTY,
      text: typeof saved.text === 'string' ? saved.text : '',
      slots: Array.isArray(saved.slots) ? saved.slots : [],
    };
  } catch {
    return EMPTY;
  }
}

function save(date: string, slotId: string | undefined, state: State) {
  try {
    if (!state.text && state.slots.length === 0)
      localStorage.removeItem(storageKey(date, slotId));
    else
      localStorage.setItem(
        storageKey(date, slotId),
        JSON.stringify({ text: state.text, slots: state.slots, savedAt: Date.now() }),
      );
  } catch {
    // Unsaved is fine; see load().
  }
}

const toSlots = (grams: number[]): Slot[] =>
  grams.map((g) => ({ id: newId(), grams: g }));

/** Slots still waiting for a food. */
const openOf = (s: State): Slot[] => s.slots.filter((x) => !x.food);

/** The row you tapped, while it is still there. */
const tappedOf = (s: State): Slot | null =>
  s.forced ? (s.slots.find((x) => x.id === s.activeId) ?? null) : null;

/** Fold any half-typed weight into a slot, as if a separator had followed it. */
function committed(s: State): State {
  const g = parseWeight(s.text);
  if (g === null) return { ...s, text: '' };
  return { ...s, text: '', slots: [...s.slots, ...toSlots([g])] };
}

export function useWeighIn(date: string, slotId?: string) {
  const [state, setState] = useState<State>(() => load(date, slotId));
  const ref = useRef(state);
  const forKey = useRef(`${date}|${slotId ?? ''}`);
  const forDate = useRef(date);
  const forSlot = useRef(slotId);

  const apply = (next: State) => {
    ref.current = next;
    save(forDate.current, forSlot.current, next);
    setState(next);
  };

  useEffect(() => {
    const nextKey = `${date}|${slotId ?? ''}`;
    if (forKey.current === nextKey) return;
    forKey.current = nextKey;
    forDate.current = date;
    forSlot.current = slotId;
    const loaded = load(date, slotId);
    ref.current = loaded;
    setState(loaded);
  }, [date, slotId]);

  return {
    text: state.text,
    slots: state.slots,
    /** The row you tapped, which takes the next food whatever is guessed for it. */
    tapped: tappedOf(state),

    setText(text: string) {
      const { done, rest } = splitWeights(text);
      const s = ref.current;
      apply({ ...s, text: rest, slots: [...s.slots, ...toSlots(done)] });
    },

    /** Enter, or leaving the field: the number being typed is finished. */
    commit() {
      apply(committed(ref.current));
    },

    activate(id: string) {
      apply({ ...ref.current, activeId: id, forced: true });
    },

    /** Take the food back off a weight, which the next pick then goes to. */
    reopen(id: string) {
      const s = ref.current;
      const slots = s.slots.map((x) =>
        x.id === id ? { id: x.id, grams: x.grams } : x,
      );
      apply({ ...s, slots, activeId: id, forced: true });
    },

    removeSlot(id: string) {
      const s = ref.current;
      apply({ ...s, slots: s.slots.filter((x) => x.id !== id) });
    },

    /** Backspace in an empty field takes back the last weight. */
    removeLastSlot() {
      const s = ref.current;
      apply({ ...s, slots: s.slots.slice(0, -1) });
    },

    /**
     * Put this food on a weight: the slot you tapped, or else the open slot
     * it fits. The slot is returned, filled; null when no slot is open,
     * which is the caller's cue to ask for an amount the usual way.
     *
     * `guesses` is what each open slot is taken to be. Picking a guessed food
     * accepts the guess; any other food goes to a slot without one, so that
     * guesses you are happy with are not written over.
     */
    take(
      food: FoodResponse,
      guesses: ReadonlyMap<string, FoodResponse> = new Map(),
    ): Slot | null {
      const s = committed(ref.current);
      const open = openOf(s);
      const unguessed = open.filter((x) => !guesses.has(x.id));
      const target =
        tappedOf(s) ??
        open.find((x) => guesses.get(x.id)?.id === food.id) ??
        pickSlot(unguessed.length > 0 ? unguessed : open, null, usualAmount(food));
      if (!target) {
        apply(s);
        return null;
      }
      const filled = { ...target, food };
      const slots = s.slots.map((x) => (x.id === target.id ? filled : x));
      // On to the next weight still waiting, in the order you weighed.
      apply({ ...s, slots, activeId: null, forced: false });
      return filled;
    },

    /** Done with these: they are on the log now. Any typed since stay. */
    clear(done: readonly Slot[]) {
      const s = ref.current;
      const ids = new Set(done.map((x) => x.id));
      apply({
        ...s,
        slots: s.slots.filter((x) => !ids.has(x.id)),
        activeId: null,
        forced: false,
      });
    },

    /** Back from the log after an undo, ahead of anything typed since. */
    restore(slots: Slot[]) {
      const s = ref.current;
      apply({ ...s, slots: [...slots, ...s.slots], activeId: null, forced: false });
    },
  };
}

export type WeighIn = ReturnType<typeof useWeighIn>;
