import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, CalendarClock, Check, Equal, MoreVertical, Repeat } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatAmount } from '../../utils/format'
import { RecordGlyph } from '../common/IconColorPicker'
import ActionSheet, { type ActionSheetAction } from '../common/ActionSheet'
import OverflowMenu from '../common/OverflowMenu'
import { controlHeightClass } from '../common/formStyles'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { usePermissions } from '../../hooks/usePermissions'
import type { CalendarEntryActions } from '../../hooks/useCalendarPlannedActions'
import type { CalendarEntry } from '../../types'

interface Props {
  entry: CalendarEntry
  /** The page's entry actions (pay, move); absent or viewer-gated, the
   *  row is just its record link. */
  actions?: CalendarEntryActions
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

// The row's kebab: a compact square beside the amount; the tap target is
// the `.touch-hit` expanded hit area, like the chip's kebab.
const ROW_KEBAB_CLASS =
  'shrink-0 flex h-6 w-6 items-center justify-center rounded-sm text-text-muted hover:text-text hover:bg-surface-hover transition-colors touch-hit ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

/** One row of the day list: the category's glyph (or the kind's when the
 *  entry has none), the name, the category and the amount in mono.
 *  Forecast rows carry a dashed outline and the word "Forecast" (a
 *  projection, not a record); overdue planned rows use the warning text
 *  color and the word "Overdue"; a transaction booked from a plan is
 *  marked "From planned" so it is not mistaken for a manual entry. The
 *  row itself opens the entry's record; a pending planned row adds a
 *  kebab whose menu pays the item or moves it to another date. */
export default function CalendarEntryRow({ entry, actions }: Props) {
  const { t } = useTranslation('calendar')
  const { canWrite } = usePermissions()
  const isTouch = useIsTouch()
  const [sheetOpen, setSheetOpen] = useState(false)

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

  const target = entryTarget(entry)

  const iconKey = entry.type !== null && (entry.kind === 'transaction' || entry.type === 'transfer') ? entry.type : entry.kind
  const Icon = ICON_BY_KEY[iconKey] || CalendarClock
  const leading = entry.category?.icon != null
    ? <RecordGlyph icon={entry.category.icon} color={entry.category.color} size={14} />
    : <Icon size={14} strokeWidth={1.5} aria-hidden="true" className="shrink-0 text-text-muted" />

  const amountClass = entry.type === 'income' ? 'text-positive-text' : 'text-text'

  const rowClass =
    'flex w-full items-center gap-2 px-2 rounded-sm text-xs transition-colors ' +
    `${controlHeightClass} ` +
    (entry.kind === 'forecast'
      ? 'border border-dashed border-border bg-surface hover:bg-surface-hover '
      : 'hover:bg-surface-hover ')
  const rowRing =
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'
  const linkClass = `flex min-w-0 flex-1 items-center gap-2 text-left ${rowRing}`

  const body = (
    <>
      {leading}
      <span className={`flex-1 min-w-[2.5rem] truncate text-left ${entry.status === 'overdue' ? 'text-warning-text' : 'text-text'}`}>
        {entry.name}
      </span>
      {entry.category !== null && (
        <span className="min-w-0 truncate text-text-muted">{entry.category.name}</span>
      )}
      {entry.type === 'transfer' && entry.account_name !== null && (
        <span className="min-w-0 truncate text-text-muted">{entry.account_name}</span>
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

  if (menu.length === 0) {
    return <Link to={target} className={rowClass + ' ' + rowRing}>{body}</Link>
  }

  // The menu variant: the record link and the kebab are siblings (a button
  // inside an anchor is invalid HTML); the wrapper carries the row's
  // visual register while each interactive child keeps its own focus ring.
  const moreAria = t('entryActions.moreAria', { name: entry.name })
  return (
    <div className={rowClass}>
      <Link to={target} className={linkClass}>{body}</Link>
      {isTouch ? (
        <button type="button" aria-label={moreAria} className={ROW_KEBAB_CLASS} onClick={() => setSheetOpen(true)}>
          <MoreVertical size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      ) : (
        <OverflowMenu label={moreAria} actions={menu} triggerClassName={ROW_KEBAB_CLASS} icon={MoreVertical} />
      )}
      {isTouch && (
        <ActionSheet open={sheetOpen} onClose={() => setSheetOpen(false)} title={entry.name} actions={menu} />
      )}
    </div>
  )
}
