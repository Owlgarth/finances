import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, CalendarClock, Check, Equal, MoreVertical, Repeat } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { bookmarkColorVar } from '../bookmarks/bookmarkMeta'
import { formatAmount } from '../../utils/format'
import ActionSheet, { type ActionSheetAction } from '../common/ActionSheet'
import OverflowMenu from '../common/OverflowMenu'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { usePermissions } from '../../hooks/usePermissions'
import type { CalendarEntryActions } from '../../hooks/useCalendarPlannedActions'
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

// The chip's kebab: a 16px square beside the amount. A chip column sits
// far below the 44px coarse floor, so the tap target is the `.touch-hit`
// expanded hit area - the same register the small icon buttons use.
const CHIP_KEBAB_CLASS =
  'shrink-0 flex h-4 w-4 items-center justify-center rounded-sm text-text-muted hover:text-text transition-colors touch-hit ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

interface Props {
  entry: CalendarEntry
  /** The page's entry actions (pay, move); absent or viewer-gated, the
   *  chip is just its record link. */
  actions?: CalendarEntryActions
  /** Marks a pending planned chip as the chip drag's source - the grid
   *  arms the machinery only at 1024px and up with a mouse. */
  draggable?: boolean
  /** True while this chip is the live drag's source (muted). */
  dimmed?: boolean
}

/** One entry as a compact chip inside a Month or Week cell: the category's
 *  palette dot (or the kind's glyph when the entry has none), the name
 *  truncated, the amount in mono. The currency and the status words stay
 *  out of the visible chip - a cell column is well under 100px wide - and
 *  ride the accessible name and the hover title instead. Overdue chips
 *  take the warning text color; forecasts keep the day list row's dashed
 *  outline. The chip opens the entry's record; a pending planned chip adds
 *  a kebab whose menu pays the item or moves it to another date, and (at
 *  1024px and up) the chip body itself is a drag handle for the move. */
export default function EntryChip({ entry, actions, draggable = false, dimmed = false }: Props) {
  const { t } = useTranslation('calendar')
  const { canWrite } = usePermissions()
  const isTouch = useIsTouch()
  const [sheetOpen, setSheetOpen] = useState(false)

  // Pay and move belong to a pending planned item: an upcoming or overdue
  // plan. Transactions, transfers, paid plans (no status) and forecasts
  // open their record and carry nothing else.
  const menu: ActionSheetAction[] =
    actions !== undefined && canWrite && entry.kind === 'planned' && entry.status !== null
      ? [
          {
            label: t(entry.type === 'income' ? 'entryActions.markPaidIncome' : 'entryActions.markPaid'),
            icon: Check,
            disabled: actions.pending,
            onSelect: () => actions.markPaid(entry),
          },
          {
            label: t('entryActions.moveTo'),
            icon: CalendarClock,
            disabled: actions.pending,
            onSelect: () => actions.openMovePicker(entry),
          },
        ]
      : []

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

  const chipBase =
    'flex items-center gap-1 w-full min-w-0 h-4 px-1 rounded-sm text-[10px] ' +
    (entry.kind === 'forecast'
      ? 'border border-dashed border-border bg-surface '
      : 'hover:bg-surface-hover ')
  const chipRing =
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'
  const dimClass = dimmed ? ' opacity-40' : ''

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
    return <div className={chipBase + dimClass}>{body}</div>
  }

  if (menu.length === 0) {
    return (
      <Link to={target} aria-label={label} title={label} className={chipBase + chipRing + dimClass}>
        {body}
      </Link>
    )
  }

  // The menu variant: the record link and the kebab are siblings (a button
  // inside an anchor is invalid HTML), the wrapper carries the chip's
  // visual register while each interactive child keeps its own focus ring.
  // data-entry-drag marks the body as the grid's drag source;
  // data-entry-key mirrors the render key so the grid can find the dragged
  // entry again.
  const key = `${entry.kind}-${entry.id}`
  const moreAria = t('entryActions.moreAria', { name: entry.name })
  return (
    <div
      className={chipBase + dimClass + (draggable ? ' cursor-grab' : '')}
      data-entry-drag={draggable ? key : undefined}
      data-entry-key={key}
    >
      <Link
        to={target}
        aria-label={label}
        title={label}
        className={`flex min-w-0 flex-1 items-center gap-1 text-left ${chipRing}`}
      >
        {body}
      </Link>
      {isTouch ? (
        <button type="button" aria-label={moreAria} className={CHIP_KEBAB_CLASS} onClick={() => setSheetOpen(true)}>
          <MoreVertical size={12} strokeWidth={1.5} aria-hidden="true" />
        </button>
      ) : (
        <OverflowMenu label={moreAria} actions={menu} triggerClassName={CHIP_KEBAB_CLASS} icon={MoreVertical} />
      )}
      {isTouch && (
        <ActionSheet open={sheetOpen} onClose={() => setSheetOpen(false)} title={entry.name} actions={menu} />
      )}
    </div>
  )
}
