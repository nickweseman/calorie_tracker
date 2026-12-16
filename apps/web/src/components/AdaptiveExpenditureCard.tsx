import type { AdaptiveExpenditureResult } from '@eats/shared';
import { useState } from 'react';
import { Card } from './ui.tsx';

/**
 * Read-only adaptive maintenance expenditure estimate (Phase 12 workstream 4).
 * Displayed for context only — never changes goals, targets, or weekly budget,
 * and never uses activity/workouts as an input.
 */
export function AdaptiveExpenditureCard({
  estimate,
  compact = false,
}: {
  estimate: AdaptiveExpenditureResult;
  compact?: boolean;
}) {
  const [showLimits, setShowLimits] = useState(false);

  if (compact) {
    if (estimate.estimatedKcal === null) return null;
    return (
      <div className="bg-surface border-line flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[11px]">
        <div className="min-w-0">
          <span className="text-muted">Adaptive maintenance </span>
          <span className="figure text-ink font-semibold">
            {estimate.estimatedKcal.toLocaleString('en-US')} kcal/d
          </span>
          {estimate.marginKcal !== null && (
            <span className="figure text-faint"> (±{estimate.marginKcal})</span>
          )}
          {estimate.status !== 'ready' && (
            <span className="text-faint">
              {' '}
              · {estimate.status === 'insufficient' ? 'seeded from profile' : 'building'}
            </span>
          )}
        </div>
        {estimate.staticKcal !== null && (
          <span className="figure text-faint">
            Static {estimate.staticKcal.toLocaleString('en-US')}
          </span>
        )}
      </div>
    );
  }

  return (
    <Card>
      <div className="mb-2 flex items-start justify-between gap-2">
        <div>
          <h2 className="text-ink text-[15px] font-semibold">Adaptive maintenance</h2>
          <p className="text-faint text-[11px]">
            Read-only estimate from eaten intake &amp; weight trend (last 28 days)
          </p>
        </div>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
            estimate.status === 'ready'
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              : 'bg-surface-2 text-muted'
          }`}
        >
          {estimate.status === 'ready'
            ? 'Measured'
            : estimate.status === 'building'
              ? 'Building'
              : 'Collecting data'}
        </span>
      </div>

      {estimate.estimatedKcal !== null ? (
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 gap-2">
            <div className="bg-surface rounded-xl px-3 py-2.5">
              <p className="text-faint text-[10px] uppercase tracking-wide">
                Adaptive estimate
              </p>
              <p className="figure text-ink text-[20px] leading-tight font-semibold">
                {estimate.estimatedKcal.toLocaleString('en-US')}
                <span className="text-faint text-[11px] font-normal"> kcal/d</span>
              </p>
              {estimate.lowKcal !== null && estimate.highKcal !== null && (
                <p className="figure text-muted mt-0.5 text-[11px]">
                  Window: {estimate.lowKcal.toLocaleString('en-US')}–
                  {estimate.highKcal.toLocaleString('en-US')} kcal
                </p>
              )}
            </div>
            <div className="bg-surface rounded-xl px-3 py-2.5">
              <p className="text-faint text-[10px] uppercase tracking-wide">
                Static formula
              </p>
              <p className="figure text-ink text-[20px] leading-tight font-semibold">
                {estimate.staticKcal !== null
                  ? estimate.staticKcal.toLocaleString('en-US')
                  : '—'}
                {estimate.staticKcal !== null && (
                  <span className="text-faint text-[11px] font-normal"> kcal/d</span>
                )}
              </p>
              <p className="text-faint mt-0.5 text-[11px]">Mifflin-St Jeor</p>
            </div>
          </div>

          <div className="text-muted figure flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
            <span>{estimate.completeDays} complete days</span>
            <span>· {estimate.weightCount} weigh-ins</span>
            {estimate.avgIntakeKcal !== null && (
              <span>· Avg eaten {estimate.avgIntakeKcal.toLocaleString('en-US')} kcal</span>
            )}
            {estimate.weightSlopeLbPerWeek !== null && (
              <span>
                · Weight {estimate.weightSlopeLbPerWeek > 0 ? '+' : ''}
                {estimate.weightSlopeLbPerWeek.toFixed(2)} lb/wk
              </span>
            )}
          </div>

          {estimate.status === 'insufficient' && (
            <p className="text-muted text-[11px] leading-relaxed">
              Need at least 5 complete logged days and 3 weigh-ins spanning 7+ days to blend in
              your measured expenditure. Showing your static profile estimate for now.
            </p>
          )}
        </div>
      ) : (
        <p className="text-muted text-xs leading-relaxed">
          Log at least 5 complete days and 3 weigh-ins over 7+ days (or complete your profile in
          Settings) to see an adaptive maintenance estimate.
        </p>
      )}

      <div className="border-line mt-2.5 border-t pt-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-faint text-[11px]">
            Display only — never changes goals or budgets. Activity never adjusts targets.
          </p>
          <button
            type="button"
            onClick={() => setShowLimits((v) => !v)}
            className="text-accent shrink-0 text-[11px] underline underline-offset-2"
          >
            {showLimits ? 'Hide notes' : 'Limits'}
          </button>
        </div>
        {showLimits && (
          <p className="text-faint mt-1.5 text-[11px] leading-relaxed">
            Excludes partial today and planned entries. Consistent under-logging biases the
            estimate low (though targets derived from the same logging habit stay consistent),
            and sudden carb increases refill glycogen + water, creating a temporary upward weight
            slope for ~1 week.
          </p>
        )}
      </div>
    </Card>
  );
}
