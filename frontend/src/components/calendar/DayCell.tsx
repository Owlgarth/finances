import { useTranslation } from 'react-i18next'
import type { KeyboardEvent } from 'react'
import { todayIsoDate } from '../../utils/dates'
import EntryChip from './EntryChip'
import type { CalendarDay, CalendarEntry } from '../../types'

// A cell renders at most this many chips; the rest collapse into the
// "+N more" line below them.
const MAX_CELL_CHIPS = 3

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
}

/** One day of the Month grid: the day number (today in a ring, other
 *  months muted), up to three entry chips and a "+N more" line. The cell
 *  itself opens the day; the chips keep their own record links behind a
 *  single stopPropagation seam. */
export default function DayCell({ dateIso, day, chips, inMonth, selected, focused, name, onOpen, onKeyDown }: Props) {
  const { t } = useTranslation('calendar')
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
        'flex flex-col items-stretch gap-0.5 p-1 min-h-24 cursor-pointer hover:bg-surface-hover ' +
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus ' +
        (selected ? 'bg-surface-hover' : 'bg-surface')
      }
    >
      <span
        className={
          'self-start inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1 rounded-sm text-[11px] font-mono tabular-nums leading-none ' +
          (isToday ? 'border border-text font-medium ' : '') +
          (inMonth ? 'text-text' : 'text-text-muted')
        }
      >
        {Number(dateIso.slice(8, 10))}
      </span>
      {/* One seam over the cell's interactive children: their clicks must
          not bubble into the cell's open-the-day handler, and their
          activation keys must keep their own native behavior. The keydown
          arm stops ONLY the activation keys, so Escape, Tab and every
          other shortcut still reach the page. */}
      <div
        className="flex flex-col gap-0.5 min-w-0"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
        }}
      >
        {visibleChips.map((entry) => (
          <EntryChip key={`${entry.kind}-${entry.id}`} entry={entry} />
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
