import { useTranslation } from 'react-i18next'
import type { TransactionTotalItem } from '../../types'
import { formatAmount } from '../../utils/format'

interface PaidFoldProps {
  /** How many paid items the fold stands for. */
  count: number
  /** Per-currency paid totals for the range. Currencies never convert -
      a multi-currency month lists every code. */
  totals: TransactionTotalItem[]
  /** Opens the paid items (the page's Paid tab, same date range). */
  onOpen: () => void
}

/** The one line a month's paid items fold into: "{{count}} paid" plus the
 *  paid total on the right. A full-row button - tapping it opens the paid
 *  items. Rendered at the end of the list container (its divider comes from
 *  the container's divide-y), or in its own bordered box when the rest of
 *  the list is empty. */
export default function PaidFold({ count, totals, onOpen }: PaidFoldProps) {
  const { t } = useTranslation('planned')
  const totalsText = totals.map((item) => `${formatAmount(item.total)} ${item.currency}`).join(', ')
  return (
    <button
      type="button"
      onClick={onOpen}
      className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left text-sm text-text-muted hover:bg-surface-hover active:bg-surface-hover transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
    >
      <span>{t('paidFold.label', { count })}</span>
      {totalsText !== '' && <span className="font-mono text-xs whitespace-nowrap">{totalsText}</span>}
    </button>
  )
}
