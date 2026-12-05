import { Link } from 'react-router-dom'
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, CalendarClock, Equal, Repeat } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { bookmarkColorVar } from '../bookmarks/bookmarkMeta'
import { formatAmount } from '../../utils/format'
import type { CalendarEntry } from '../../types'

// Glyphs for entries without a category - the same mapping the day list's
// rows use (CalendarEntryRow): the direction arrows for transactions (type
// carries income/expense), the swap for a transfer, the pending clock for
// a plan and the repeat for a forecast. Lookup by key, never a resolver
// call - the render-time component rule reads a call-assigned identifier
// as a component created during render.
const ICON_BY_KEY: Record<string, LucideIcon> = {
  income: ArrowDownLeft,
  expense: ArrowUpRight,
  adjustment: Equal,
  transaction: ArrowUpRight,
  transfer: ArrowLeftRight,
  planned: CalendarClock,
  forecast: Repeat,
}

// Mirrors CalendarEntryRow's route mapping - the second consumer of the
// same shape; extract to a shared util when a third consumer needs it.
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

interface Props {
  entry: CalendarEntry
}

/** One entry as a compact chip inside a Month grid cell: the category's
 *  palette dot (or the kind's glyph when the entry has none), the name
 *  truncated, the amount in mono. The currency and the status words stay
 *  out of the visible chip - a cell column is well under 100px wide - and
 *  ride the accessible name and the hover title instead. Overdue chips
 *  take the warning text color; forecasts keep the day list row's dashed
 *  outline. The chip opens the entry's record. */
export default function EntryChip({ entry }: Props) {
  const { t } = useTranslation('calendar')
  const overdue = entry.status === 'overdue'
  const iconKey = entry.kind === 'transaction' && entry.type !== null ? entry.type : entry.kind
  const Icon = ICON_BY_KEY[iconKey] || CalendarClock

  const labelParts = [entry.name]
  if (overdue) labelParts.push(t('tags.overdue'))
  if (entry.kind === 'forecast') labelParts.push(t('tags.forecast'))
  const label = [...labelParts, `${formatAmount(entry.amount)} ${entry.currency_code}`].join(', ')

  const leading = entry.category !== null
    ? (
        // Palette CSS variables (user-chosen color data, not theme tokens),
        // shared with the bookmark swatches and record glyphs.
        <span
          aria-hidden="true"
          className="w-2 h-2 shrink-0 rounded-sm"
          style={{ backgroundColor: bookmarkColorVar(entry.category.color) }}
        />
      )
    : <Icon size={12} strokeWidth={1.5} aria-hidden="true" className="shrink-0 text-text-muted" />

  const chipClass =
    'flex items-center gap-1 w-full min-w-0 h-4 px-1 rounded-sm text-[10px] ' +
    (entry.kind === 'forecast'
      ? 'border border-dashed border-border bg-surface '
      : 'hover:bg-surface-hover ') +
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

  const body = (
    <>
      {leading}
      <span className={`flex-1 min-w-[1.25rem] truncate text-left ${overdue ? 'text-warning-text' : 'text-text'}`}>
        {entry.name}
      </span>
      <span className={`shrink-0 font-mono tabular-nums whitespace-nowrap ${overdue ? 'text-warning-text' : 'text-text-muted'}`}>
        {formatAmount(entry.amount)}
      </span>
    </>
  )

  // A forecast without its rule id cannot link anywhere - renders inert
  // rather than pointing at a dead address (the day list row's shape).
  const target = entryTarget(entry)
  if (target === null) {
    return <div className={chipClass} title={label}>{body}</div>
  }
  return (
    <Link to={target} aria-label={label} title={label} className={chipClass}>
      {body}
    </Link>
  )
}
