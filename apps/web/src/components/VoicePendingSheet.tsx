import { round, type VoicePendingQueueResponse } from '@eats/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api.ts';
import { formatTime12h, humanDate } from '../lib/labels.ts';
import { FoodIcon } from './FoodIcon.tsx';
import { Sheet } from './Sheet.tsx';
import { SourceBadge } from './SourceBadge.tsx';
import { Button, ErrorNote } from './ui.tsx';

/**
 * Pending voice new-food approvals queue opened from Today's banner.
 * Groups items from the same voice note together (shared meal/date/timestamp/transcript),
 * shows per-row Approve / Dismiss buttons, and provides Approve all at the top.
 */
export function VoicePendingSheet({
  queue,
  today,
  onClose,
  onNotice,
}: {
  queue: VoicePendingQueueResponse;
  today: string;
  onClose: () => void;
  onNotice: (msg: string) => void;
}) {
  const qc = useQueryClient();

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ['voice', 'pending'] });
    void qc.invalidateQueries({ queryKey: ['day'] });
    void qc.invalidateQueries({ queryKey: ['summary'] });
    void qc.invalidateQueries({ queryKey: ['recent'] });
  };

  const approveOne = useMutation({
    mutationFn: (id: string) => api.approveVoicePending(id),
    onSuccess: () => {
      invalidateAll();
      if (queue.totalCount <= 1) {
        onNotice('Approved and logged voice item');
        onClose();
      }
    },
  });

  const dismissOne = useMutation({
    mutationFn: (id: string) => api.dismissVoicePending(id),
    onSuccess: () => {
      invalidateAll();
      if (queue.totalCount <= 1) {
        onClose();
      }
    },
  });

  const approveAll = useMutation({
    mutationFn: () => api.approveAllVoicePending(),
    onSuccess: (res) => {
      invalidateAll();
      onNotice(
        res.failed > 0
          ? `Approved ${res.approved} items (${res.failed} failed)`
          : `Approved and logged ${res.approved} voice ${res.approved === 1 ? 'item' : 'items'}`,
      );
      if (res.failed === 0) onClose();
    },
  });

  const busy = approveOne.isPending || dismissOne.isPending || approveAll.isPending;
  const err = [approveOne.error, dismissOne.error, approveAll.error].find(Boolean);

  return (
    <Sheet
      title={`Pending voice approvals (${queue.totalCount})`}
      onClose={onClose}
    >
      <div className="space-y-4">
        {queue.totalCount > 1 && (
          <Button
            type="button"
            className="w-full"
            disabled={busy}
            onClick={() => approveAll.mutate()}
          >
            {approveAll.isPending
              ? 'Approving all…'
              : `Approve all (${queue.totalCount})`}
          </Button>
        )}

        {err && (
          <ErrorNote>
            {err instanceof ApiError ? err.message : "Couldn't update pending item."}
          </ErrorNote>
        )}

        {queue.groups.length === 0 ? (
          <p className="text-muted py-6 text-center text-[13px]">
            No voice items pending approval.
          </p>
        ) : (
          <div className="space-y-4">
            {queue.groups.map((group) => (
              <div
                key={group.groupId}
                className="border-line bg-surface space-y-2.5 rounded-2xl border p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
                  <span className="text-ink font-medium">
                    {group.slotName} · {humanDate(group.loggedOn, today)}
                  </span>
                  <span className="figure text-faint">
                    {formatTime12h(group.createdAt)}
                  </span>
                </div>
                <p className="text-muted text-[11px] italic">
                  &ldquo;{group.transcript}&rdquo;
                </p>

                <ul className="divide-line divide-y">
                  {group.items.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-start gap-2.5 py-2.5 first:pt-1 last:pb-0"
                    >
                      <FoodIcon
                        name={item.candidateName}
                        brand={item.candidateBrand}
                        size="xxs"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-ink line-clamp-2 text-[13px] font-medium leading-snug">
                          {item.candidateName}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                          <SourceBadge source={item.externalSource} />
                          <span className="bg-accent/15 text-accent rounded-full px-1.5 py-0.5 text-[10px] font-medium">
                            New
                          </span>
                          <span className="figure text-muted text-[11px]">
                            {item.gramsUnknown
                              ? `${round(item.grams / 100, 1)} srv`
                              : `${round(item.grams, 0)} g`}
                            {item.estimatedKcal !== null
                              ? ` · ~${item.estimatedKcal} kcal`
                              : ''}
                          </span>
                        </div>
                        <div className="mt-2 flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => approveOne.mutate(item.id)}
                            className="bg-accent text-surface min-h-8 rounded-lg px-3 text-[11px] font-medium disabled:opacity-50"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => dismissOne.mutate(item.id)}
                            className="border-line text-muted active:text-danger min-h-8 rounded-lg border px-2.5 text-[11px] disabled:opacity-50"
                          >
                            Dismiss
                          </button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </Sheet>
  );
}
