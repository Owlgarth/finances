import { Link } from 'react-router-dom'
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, CalendarClock, Check, Equal, MoreVertical, Repeat } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { bookmarkColorVar } from '../bookmarks/bookmarkMeta'
import { formatAmount } from '../../utils/format'
import { compact } from '../charts/ticks'
import type { ActionSheetAction } from '../common/ActionSheet'
import OverflowMenu from '../common/OverflowMenu'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { useMultiCurrency } from '../../hooks/useDomain'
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

// The chip's kebab trigger: a 16px square overlaid on the chip's corner
// while the chip is hovered or holds focus. It renders with a fine pointer
// only - touch finds the same actions in the day list - so the `.touch-hit`
// expanded hit area has no coarse-pointer neighbors to collide with.
const CHIP_KEBAB_CLASS =
  'shrink-0 flex h-4 w-4 items-center justify-center rounded-sm text-text-muted hover:text-text transition-colors touch-hit ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

/** The amount as a cell column can hold it: whole units, and the compact
 *  form from a million up. Amounts under one keep their cents, because
 *  rounding would show zero. */
function chipAmount(amount: string): string {
  const value = Math.abs(parseFloat(amount))
  if (value < 1) return formatAmount(amount)
  if (value >= 1_000_000) return compact(amount)
  return formatAmount(Math.round(parseFloat(amount))).slice(0, -3)
}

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

/** One entry as a compact chip inside a Month or Week cell: the
 *  name on up to two lines, and under it the category's palette dot (or the
 *  kind's glyph when the entry has none) with the amount in mono. Income is
 *  green with a plus and overdue takes the warning color; the status words
 *  ride the accessible name and the hover title. Forecasts keep the day list row's dashed
 *  outline. The chip opens the entry's record; with a fine pointer a pending
 *  planned chip adds a kebab (on hover or focus) whose menu pays the item or
 *  moves it to another date - touch finds both in the day list - and (at
 *  1024px and up) the chip body itself is a drag handle for the move. */
export default function EntryChip({ entry, actions, draggable = false, dimmed = false }: Props) {
  const { t } = useTranslation('calendar')
  const { canWrite } = usePermissions()
  const isTouch = useIsTouch()
  const multiCurrency = useMultiCurrency()

  // Pay and move belong to a pending planned item: an upcoming or overdue
  // plan. Transactions, transfers, paid plans (no status) and forecasts
  // open their record and carry nothing else.
  const suffix = entry.type === 'income' ? 'Income' : entry.type === 'transfer' ? 'Transfer' : ''
  const menu: ActionSheetAction[] =
    actions !== undefined && canWrite && entry.kind === 'planned' && entry.status !== null
      ? [
          {
            label: t(`entryActions.markPaid${suffix}`),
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
  const iconKey = entry.type !== null && (entry.kind === 'transaction' || entry.type === 'transfer') ? entry.type : entry.kind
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
    'flex w-full min-w-0 px-1.5 py-1 rounded-sm text-[11px] leading-tight border-l-2 ' +
    (overdue ? 'border-l-warning ' : entry.type === 'income' ? 'border-l-positive ' : 'border-l-border ') +
    (entry.kind === 'forecast'
      ? 'border border-dashed border-border bg-surface '
      : 'bg-surface-hover ')
  const chipRing =
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'
  const dimClass = dimmed ? ' opacity-40' : ''

  const body = (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className={`line-clamp-2 break-words text-left font-medium ${overdue ? 'text-warning-text' : 'text-text'}`}>
        {entry.name}
      </span>
      <span className="flex min-w-0 items-center gap-1">
        {leading}
        <span
          className={`truncate font-mono text-[10px] tabular-nums ${overdue ? 'text-warning-text' : entry.type === 'income' ? 'text-positive-text' : 'text-text-muted'}`}
        >
          {entry.type === 'income' ? '+' : ''}{chipAmount(entry.amount)}
          {/* The code needs a wider cell than a tablet has; the hover title
              and the accessible name always carry it. */}
          {multiCurrency && <span className="hidden @min-[7rem]:inline"> {entry.currency_code}</span>}
        </span>
      </span>
    </span>
  )

  // A forecast without its rule id cannot link anywhere - renders inert
  // rather than pointing at a dead address (the day list row's shape).
  const target = entryTarget(entry)
  if (target === null) {
    return <div className={chipBase + dimClass}>{body}</div>
  }

  if (menu.length === 0 || isTouch) {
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
      className={chipBase + 'relative group/chip' + dimClass + (draggable ? ' cursor-grab' : '')}
      data-entry-drag={draggable ? key : undefined}
      data-entry-key={key}
    >
      <Link
        to={target}
        aria-label={label}
        title={label}
        className={`flex min-w-0 flex-1 text-left ${chipRing}`}
      >
        {body}
      </Link>
      {/* Laid over the chip's corner while the chip is hovered or holds focus:
          in the flow it would take the name's room in every cell. */}
      <span className="absolute right-0 top-0 flex items-center rounded-sm bg-surface-hover opacity-0 group-hover/chip:opacity-100 group-focus-within/chip:opacity-100">
        <OverflowMenu label={moreAria} actions={menu} triggerClassName={CHIP_KEBAB_CLASS} icon={MoreVertical} />
      </span>
    </div>
  )
}
