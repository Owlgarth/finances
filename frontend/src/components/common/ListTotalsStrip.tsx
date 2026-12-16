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
  isLoading: boolean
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
export default function ListTotalsStrip({ caption, items, groupLabel, tone, help, isLoading }: ListTotalsStripProps) {
  if (!isLoading && items.length === 0) return null

  return (
    <div className="mb-4 text-xs">
      {isLoading ? (
        // The skeleton mirrors the loaded line's structure (same baseline
        // aligned flex, one sans box, one mono box) so the strip holds the
        // loaded line's exact height while totals load and rows below it do
        // not jump when the real line lands. The nbsp gives the amount bar
        // the mono font's baseline metrics; a bare fixed-height bar is
        // shorter than the loaded line. Totals that wrap onto several lines
        // (several currencies or groups on narrow widths) still add their
        // extra lines on arrival - the loading state cannot know the line
        // count.
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1" aria-hidden="true">
          <span className="text-text-muted">
            <span className="inline-block h-2 w-40 rounded-sm bg-surface-muted animate-pulse" />
          </span>
          <span className="whitespace-nowrap">
            <span className="inline-block h-4 w-24 rounded-sm bg-surface-muted animate-pulse font-mono">{'\u00A0'}</span>
          </span>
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
        </p>
      )}
    </div>
  )
}
