import { useTranslation } from 'react-i18next'
import type { TransactionTotalItem } from '../../types'
import { formatAmount } from '../../utils/format'

type TotalsTone = 'positive' | 'negative' | 'neutral'

interface ListTotalsStripProps {
  /** Muted leading label, e.g. "Totals - 143 transactions". */
  caption: string
  /** One item per (group, currency) pair present in the result. Currencies
      are never converted - a multi-currency view shows every code. */
  items: TransactionTotalItem[]
  /** UI-language name of a group key. The API sends a transaction type or a
      currency code; the owning page owns the catalog keys. */
  groupLabel: (group: string) => string
  /** Tone of a group's amount (income -> positive, expense -> negative). */
  tone: (group: string) => TotalsTone
  /** Trailing muted note, also exposed as its title tooltip. */
  help?: string
  /** How many listed rows no total counts, because their account is left
   *  out of totals. The strip says so, also when nothing else is counted. */
  leftOut?: number
  isLoading: boolean
  /** Upper bound on the wrapped line count (e.g. the workspace's enabled
      currency count, which the owning page already has cached). While
      loading, one skeleton line pair per hinted line is reserved, so
      totals that wrap onto several lines hold their height on arrival
      instead of pushing rows down. Absent or < 1 keeps the single-line
      skeleton. */
  lineCountHint?: number
}

const TONE_CLASS: Record<TotalsTone, string> = {
  positive: 'text-positive-text',
  negative: 'text-negative-text',
  neutral: 'text-text',
}

/**
 * Presentational totals strip for the list pages (Transactions, Planned).
 * Purely visual: the owning page runs the query and passes the results -
 * no queries live here.
 */
export default function ListTotalsStrip({ caption, items, groupLabel, tone, help, leftOut = 0, isLoading, lineCountHint }: ListTotalsStripProps) {
  const { t } = useTranslation('common')
  if (!isLoading && items.length === 0 && leftOut === 0) return null

  // One skeleton pair per hinted line, never fewer than one.
  const skeletonLines = Math.max(1, lineCountHint ?? 1)

  return (
    <div className="mb-4 text-xs">
      {isLoading ? (
        // The skeleton mirrors the loaded line's structure (same baseline
        // aligned flex, one sans box, one mono box) so the strip holds the
        // loaded line's exact height while totals load and rows below it do
        // not jump when the real line lands. The nbsp gives the amount bar
        // the mono font's baseline metrics; a bare fixed-height bar is
        // shorter than the loaded line. Totals that wrap onto several lines
        // (several currencies or groups on narrow widths) reserve one pair
        // per line the caller's lineCountHint hints at, an upper bound on
        // the wrapped line count, so the extra lines are already laid out
        // when the real line lands; without a hint the loading state stays
        // a single line.
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1" aria-hidden="true">
          <span className="text-text-muted">
            <span className="inline-block h-2 w-40 rounded-sm bg-surface-muted animate-pulse" />
          </span>
          <span className="whitespace-nowrap">
            <span className="inline-block h-4 w-24 rounded-sm bg-surface-muted animate-pulse font-mono">{'\u00A0'}</span>
          </span>
          {Array.from({ length: skeletonLines - 1 }, (_, i) => (
            <span key={i} className="whitespace-nowrap">
              <span className="inline-block h-2 w-24 rounded-sm bg-surface-muted animate-pulse" />
              {' '}
              <span className="inline-block h-4 w-24 rounded-sm bg-surface-muted animate-pulse font-mono">{'\u00A0'}</span>
            </span>
          ))}
        </p>
      ) : (
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-text-muted">{caption}</span>
          {items.map((item) => {
            // Currency-grouped totals repeat the code as the group label -
            // rendering "EUR: 100 EUR" is noise, so the label drops there.
            // A label is UI text, not money: it keeps the interface font and
            // only the amount is monospaced.
            const showGroupLabel = item.group !== item.currency
            return (
              <span key={`${item.group}-${item.currency}`} className="whitespace-nowrap">
                {showGroupLabel && (
                  <span className="text-text-muted">
                    {groupLabel(item.group)}:{' '}
                  </span>
                )}
                <span className={`font-mono ${TONE_CLASS[tone(item.group)]}`}>
                  {formatAmount(item.total)} {item.currency}
                </span>
              </span>
            )
          })}
          {help && (
            <span className="text-text-muted" title={help}>
              ({help})
            </span>
          )}
          {leftOut > 0 && <span className="text-text-muted">{t('totalsLeftOut', { count: leftOut })}</span>}
        </p>
      )}
    </div>
  )
}
