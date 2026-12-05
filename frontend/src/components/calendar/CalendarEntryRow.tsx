import { Link } from 'react-router-dom'
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, CalendarClock, Equal, Repeat } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatAmount } from '../../utils/format'
import { RecordGlyph } from '../common/IconColorPicker'
import { controlHeightClass } from '../common/formStyles'
import type { CalendarEntry } from '../../types'

interface Props {
  entry: CalendarEntry
}

// Row glyphs for entries without a category: the direction arrows for
// transactions (type carries income/expense), the swap for a transfer,
// the pending clock for a plan and the repeat for a forecast (a projected
// occurrence of a recurring rule). Lookup by key, never a resolver call -
// the render-time component rule reads a call-assigned identifier as a
// component created during render.
const ICON_BY_KEY: Record<string, LucideIcon> = {
  income: ArrowDownLeft,
  expense: ArrowUpRight,
  adjustment: Equal,
  transaction: ArrowUpRight,
  transfer: ArrowLeftRight,
  planned: CalendarClock,
  forecast: Repeat,
}

// A recurring rule's panel is hosted on the planned routes; every other
// kind opens its own record route (the tier split lives in the routes -
// at 1024px and up the list pages host the record in the side panel).
function entryTarget(entry: CalendarEntry): string | null {
  switch (entry.kind) {
    case 'transaction':
      return `/transactions/${entry.id}`
    case 'transfer':
      return `/transfers/${entry.id}`
    case 'planned':
      return `/planned/${entry.id}`
    case 'forecast':
      return entry.rule_id !== null ? `/planned/rules/${entry.rule_id}` : null
  }
}

/** One row of the day list: the category's glyph (or the kind's when the
 *  entry has none), the name, the category and the amount in mono.
 *  Forecast rows carry a dashed outline and the word "Forecast" (a
 *  projection, not a record); overdue planned rows use the warning text
 *  color and the word "Overdue"; a transaction booked from a plan is
 *  marked "From planned" so it is not mistaken for a manual entry. The
 *  row itself opens the entry's record. */
export default function CalendarEntryRow({ entry }: Props) {
  const { t } = useTranslation('calendar')
  const target = entryTarget(entry)

  const iconKey = entry.kind === 'transaction' && entry.type !== null ? entry.type : entry.kind
  const Icon = ICON_BY_KEY[iconKey] || CalendarClock
  const leading = entry.category?.icon != null
    ? <RecordGlyph icon={entry.category.icon} color={entry.category.color} size={14} />
    : <Icon size={14} strokeWidth={1.5} aria-hidden="true" className="shrink-0 text-text-muted" />

  const amountClass = entry.type === 'income' ? 'text-positive-text' : 'text-text'

  const rowClass =
    'flex w-full items-center gap-2 px-2 rounded-sm text-xs transition-colors ' +
    `${controlHeightClass} ` +
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ' +
    (entry.kind === 'forecast'
      ? 'border border-dashed border-border bg-surface hover:bg-surface-hover '
      : 'hover:bg-surface-hover ')

  const body = (
    <>
      {leading}
      <span className={`flex-1 min-w-[2.5rem] truncate text-left ${entry.status === 'overdue' ? 'text-warning-text' : 'text-text'}`}>
        {entry.name}
      </span>
      {entry.category !== null && (
        <span className="min-w-0 truncate text-text-muted">{entry.category.name}</span>
      )}
      {entry.status === 'overdue' && (
        <span className="shrink-0 text-[9px] font-mono uppercase tracking-wider text-warning-text border border-warning/40 rounded-sm px-1">
          {t('tags.overdue')}
        </span>
      )}
      {entry.kind === 'forecast' && (
        <span className="shrink-0 text-[9px] font-mono uppercase tracking-wider text-text-muted border border-border rounded-sm px-1">
          {t('tags.forecast')}
        </span>
      )}
      {entry.kind === 'transaction' && entry.planned_id !== null && (
        <span className="shrink-0 text-[9px] font-mono uppercase tracking-wider text-text-muted border border-border rounded-sm px-1">
          {t('tags.fromPlanned')}
        </span>
      )}
      <span className={`shrink-0 font-mono tabular-nums whitespace-nowrap ${amountClass}`}>
        {formatAmount(entry.amount)} {entry.currency_code}
      </span>
    </>
  )

  // A forecast without its rule id cannot link anywhere - renders inert
  // rather than pointing at a dead address.
  if (target === null) {
    return <div className={rowClass}>{body}</div>
  }
  return <Link to={target} className={rowClass}>{body}</Link>
}
