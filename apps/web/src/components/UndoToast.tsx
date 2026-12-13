import { undoRemovals, useUndoable } from '../lib/pendingRemoval.ts';
import { Toast } from './Toast.tsx';

/** "Removed Kaffe · Undo", for as long as the removal can be taken back. */
export function UndoToast() {
  const waiting = useUndoable();
  if (waiting.length === 0) return null;
  const last = waiting.at(-1)!;
  return (
    <Toast action="Undo" onAction={undoRemovals}>
      <span className="flex min-w-0">
        <span className="shrink-0">Removed&nbsp;</span>
        {waiting.length > 1 ? (
          <span>{waiting.length} entries</span>
        ) : (
          <span className="truncate">{last.food}</span>
        )}
      </span>
    </Toast>
  );
}
