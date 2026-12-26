import { useTranslation } from 'react-i18next'
import InfoHint from '../common/InfoHint'
import { formatAmount } from '../../utils/format'

interface BudgetSummaryCardProps {
  /** Exact string totals (sumAmounts over the rendered rows - never
   *  summary.totals, whose scope includes archived categories). */
  planned: string
  actual: string
  remaining: string
  /** Scheduled totals for the shown currency: the exact sum, its paid
   *  part and its still-unpaid part (page-side exact subtraction). */
  scheduled: string
  scheduledPaid: string
  scheduledPending: string
  /** Remaining plan minus the still-unpaid scheduled money (page-side
   *  exact subtraction). */
  freeAfterScheduled: string
  /** Planned income dated in the period, for the shown currency. */
  expectedIncome: string
}

/** Ledger summary for the selected currency: Planned / Actual / Remaining,
 *  each label prefixed by its ledger-color swatch, then the scheduled
 *  rows without swatches - the ledger colors stay reserved for the three
 *  ledger columns, so scheduled figures keep the normal text color.
 *  Rows are label-left / value-right, stacked on phones; a 3-column grid
 *  from 640px (dormant at the current sm:hidden mount site - kept so the
 *  card is width-correct if a wider surface ever adopts it). Values are
 *  never ledger-colored (the swatch carries the color); a negative
 *  Remaining keeps its minus prefix in the normal text color. */
export default function BudgetSummaryCard({
  planned,
  actual,
  remaining,
  scheduled,
  scheduledPaid,
  scheduledPending,
  freeAfterScheduled,
  expectedIncome,
}: BudgetSummaryCardProps) {
  const { t } = useTranslation('budgets')
  const rows: { label: string; value: string; swatch?: string; sub?: string; hint?: string }[] = [
    { label: t('detail.colPlanned'), value: planned, swatch: 'bg-planned' },
    { label: t('detail.colActual'), value: actual, swatch: 'bg-actual' },
    { label: t('detail.colRemaining'), value: remaining, swatch: 'bg-remaining' },
    {
      label: t('detail.colScheduled'),
      value: scheduled,
      sub: t('detail.scheduledPaidPending', { paid: formatAmount(scheduledPaid), pending: formatAmount(scheduledPending) }),
    },
    { label: t('detail.freeAfterScheduledLabel'), value: freeAfterScheduled, hint: t('detail.freeAfterScheduledHint') },
    { label: t('detail.expectedIncome'), value: expectedIncome },
  ]
  return (
    <div className="bg-surface border border-border rounded-sm p-3 sm:grid sm:grid-cols-3 sm:gap-3">
      {rows.map(({ label, value, swatch, sub, hint }) => (
        <div key={label} className="flex items-center justify-between gap-2 sm:flex-col sm:items-start sm:gap-0.5">
          <span className="flex items-center gap-2 text-xs font-medium text-text-muted min-w-0">
            {swatch && <span className={`w-2.5 h-2.5 rounded-none shrink-0 ${swatch}`} aria-hidden="true" />}
            {label}
            {hint && <InfoHint text={hint} ariaLabel={t('detail.freeAfterScheduledAria')} />}
          </span>
          {sub ? (
            <span className="flex flex-col items-end sm:items-start">
              <span className="font-mono text-xs font-medium tabular-nums text-text whitespace-nowrap">
                {formatAmount(value)}
              </span>
              <span className="font-mono text-[10px] tabular-nums text-text-muted whitespace-nowrap">{sub}</span>
            </span>
          ) : (
            <span className="font-mono text-xs font-medium tabular-nums text-text whitespace-nowrap">
              {formatAmount(value)}
            </span>
          )}
        </div>
      ))}
    </div>
  )
}
