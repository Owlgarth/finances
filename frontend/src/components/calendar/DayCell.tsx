import { useTranslation } from 'react-i18next'
import type { KeyboardEvent } from 'react'
import CalendarAddMenu from './CalendarAddMenu'
import EntryChip from './EntryChip'
import { stopActivationKeys } from '../../utils/tappable'
import { todayIsoDate } from '../../utils/dates'
import { useIsTouch } from '../../hooks/useBreakpoint'
import type { CalendarEntryActions } from '../../hooks/useCalendarPlannedActions'
import type { CalendarDay, CalendarEntry } from '../../types'

// A cell renders at most this many chips; the rest collapse into the
// "+N more" line below them.
const MAX_CELL_CHIPS = 3

// The cell's "+": a 24px square in the day-number row, hidden below the
// desktop band where the compact layout has no room for it. Hover and
// focus reveal it in the other cells; on a touch pointer only the selected
// cell's "+" exists at all - hover reveals do not exist there, and an
// invisible button would still intercept the cell's taps.
const CELL_ADD_CLASS =
  'hidden lg:flex w-6 h-6 items-center justify-center rounded-sm text-text-muted hover:text-text hover:bg-surface-hover transition-colors touch-hit ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'
const CELL_ADD_REVEAL_CLASS =
  CELL_ADD_CLASS +
  ' opacity-0 group-hover/cell:opacity-100 group-focus-within/cell:opacity-100 focus-visible:opacity-100'

interface Props {
  /** The cell's date, yyyy-MM-dd (also the DOM anchor the grid focuses by). */
  dateIso: string
  /** The endpoint's row for the day; undefined while loading. */
  day: CalendarDay | undefined
  /** The day's single-dated entries - the week layout's chips. */
  chips: CalendarEntry[]
  /** False for the leading/trailing days of other months (muted). */
  inMonth: boolean
  /** The page's focused date - the day the side panel shows. */
  selected: boolean
  /** Roving tabindex state: the one cell the keyboard sits on. */
  focused: boolean
  /** Prebuilt accessible name (date plus counts) from the owning grid. */
  name: string
  onOpen: (dateIso: string) => void
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>, dateIso: string) => void
  /** The page's entry actions for the chips' pay/move menus. */
  actions?: CalendarEntryActions
  /** The chip drag machinery is armed - pending planned chips mark
   *  themselves as drag sources. */
  dragArmed?: boolean
  /** Key of the chip currently dragged, if it lives in this cell. */
  draggingKey?: string | null
  /** True while a chip drag hovers this cell as its drop candidate. */
  dropTarget?: boolean
}

/** One day of the Month grid: the day number (today in a ring, other
 *  months muted) with the day's add "+" beside it, up to three entry chips
 *  and a "+N more" line. The cell itself opens the day; the chips keep
 *  their own record links behind a single stopPropagation seam. */
export default function DayCell({
  dateIso,
  day,
  chips,
  inMonth,
  selected,
  focused,
  name,
  onOpen,
  onKeyDown,
  actions,
  dragArmed = false,
  draggingKey = null,
  dropTarget = false,
}: Props) {
  const { t } = useTranslation('calendar')
  const isTouch = useIsTouch()
  const isToday = dateIso === todayIsoDate()
  const visibleChips = chips.slice(0, MAX_CELL_CHIPS)
  const hiddenCount =
    Math.max((day ? day.entries.length : 0) - visibleChips.length, 0) + (day?.more ?? 0)

  return (
    <div
      role="gridcell"
      data-date={dateIso}
      aria-label={name}
      aria-selected={selected || undefined}
      aria-current={isToday ? 'date' : undefined}
      tabIndex={focused ? 0 : -1}
      onClick={() => onOpen(dateIso)}
      onKeyDown={(e) => onKeyDown(e, dateIso)}
      className={
        'group/cell flex flex-col items-stretch gap-0.5 p-1 min-h-24 cursor-pointer hover:bg-surface-hover ' +
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus ' +
        // The live drag's drop candidate carries the same outline the
        // focus ring uses, in the primary tone.
        (dropTarget ? 'outline-2 -outline-offset-2 outline-primary ' : '') +
        (selected ? 'bg-surface-hover' : 'bg-surface')
      }
    >
      <div className="flex items-start justify-between gap-1">
        <span
          className={
            'self-start inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1 rounded-sm text-[11px] font-mono tabular-nums leading-none ' +
            (isToday ? 'border border-text font-medium ' : '') +
            (inMonth ? 'text-text' : 'text-text-muted')
          }
        >
          {Number(dateIso.slice(8, 10))}
        </span>
        {/* One seam over the cell's add control: its click and its
            activation keys must not also open the day, the same shape the
            chips' seam below provides. */}
        {(!isTouch || selected) && (
          <div onClick={(e) => e.stopPropagation()} onKeyDown={stopActivationKeys}>
            <CalendarAddMenu date={dateIso} className={selected ? CELL_ADD_CLASS : CELL_ADD_REVEAL_CLASS} />
          </div>
        )}
      </div>
      {/* One seam over the cell's interactive children: their clicks must
          not bubble into the cell's open-the-day handler, and their
          activation keys must keep their own native behavior. The keydown
          arm stops ONLY the activation keys, so Escape, Tab and every
          other shortcut still reach the page. */}
      <div
        className="@container flex flex-col gap-1 min-w-0"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
        }}
      >
        {visibleChips.map((entry) => (
          <EntryChip
            key={`${entry.kind}-${entry.id}`}
            entry={entry}
            actions={actions}
            draggable={dragArmed}
            dimmed={draggingKey === `${entry.kind}-${entry.id}`}
          />
        ))}
        {hiddenCount > 0 && (
          <button
            type="button"
            onClick={() => onOpen(dateIso)}
            className="text-left text-[10px] text-text-muted rounded-sm hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
          >
            {t('moreEntries', { count: hiddenCount })}
          </button>
        )}
      </div>
    </div>
  )
}
