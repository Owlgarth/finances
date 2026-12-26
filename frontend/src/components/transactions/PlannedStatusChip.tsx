import { useTranslation } from 'react-i18next'
import { TYPE_SUFFIX } from '../../utils/amountStyle'
import type { PlannedTransaction } from '../../types'
import { toIsoDate } from '../../utils/dates'

interface Props {
  planned: PlannedTransaction
}

type ChipStatus = 'upcoming' | 'overdue' | 'paid' | 'skipped'

// Literal keys, so the translator checks each one against the catalog.
// paidIncome is an income item's paid state - it reads "Received" and
// shares the paid chip's styling.
const STATUS_KEY = {
  upcoming: 'record.status.upcoming',
  overdue: 'record.status.overdue',
  paid: 'record.status.paid',
  paidIncome: 'record.status.paidIncome',
  paidTransfer: 'record.status.paidTransfer',
  skipped: 'record.status.skipped',
} as const

// Exactly one text color per status: two color utilities on one element are
// resolved by stylesheet order, not class order. The word keeps the normal
// text color on every tint; color alone must not carry the meaning.
const STATUS_CLASS: Record<ChipStatus, string> = {
  upcoming: 'bg-surface border-border text-text',
  overdue: 'bg-warning-bg border-warning/20 text-text',
  paid: 'bg-positive-bg border-positive/20 text-text',
  skipped: 'bg-surface border-border text-text-muted',
}

const CHIP_BASE =
  'inline-flex items-center px-2 py-0.5 border rounded-sm font-mono text-[10px] font-medium uppercase tracking-wider select-none'

/** One status chip for a planned item, shared by the list row and the record
 *  so the two can never disagree. Overdue arrives on the wire (the server
 *  derives it from today for pending items); the local derivation stays as
 *  the fallback for a backend that omits the field. */
export default function PlannedStatusChip({ planned }: Props) {
  const { t } = useTranslation('planned')
  // The local date is read at render, never at module scope, so the chip is
  // still right after a day rollover in a long-lived tab.
  const isOverdue =
    planned.is_overdue != null
      ? planned.is_overdue
      : planned.planned_date < toIsoDate(new Date())
  const status: ChipStatus =
    planned.status === 'done' ? 'paid'
    : planned.status === 'cancelled' ? 'skipped'
    : isOverdue ? 'overdue'
    : 'upcoming'
  // The paid state follows the type: "Received" for income, "Transferred"
  // for a transfer. The styling stays the paid chip's.
  const label = status === 'paid' ? STATUS_KEY[`paid${TYPE_SUFFIX[planned.type]}`] : STATUS_KEY[status]
  return <span className={`${CHIP_BASE} ${STATUS_CLASS[status]}`}>{t(label)}</span>
}
