import { useTranslation } from 'react-i18next'
import { getDateLocale } from '../../i18n/dateLocales'
import { useLanguage } from '../../i18n/LanguageContext'
import { useUserPreferences } from '../../contexts/UserPreferencesContext'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { useHorizontalStepDrag } from '../../hooks/useHorizontalStepDrag'
import { monthGrid } from '../../utils/calendarGrid'
import { todayIsoDate } from '../../utils/dates'
import { calendarDayAccessibleName } from './MonthGrid'
import type { CalendarDay, CalendarEntry } from '../../types'

// The up-to-three mini marks under each day number: filled for done (a
// transaction or transfer), a ring for pending money (a plan or a
// forecast), the warning fill for overdue.
type MarkShape = 'done' | 'pending' | 'overdue'

const MARK_CLASS: Record<MarkShape, string> = {
  done: 'w-1.5 h-1.5 rounded-sm bg-text-muted',
  pending: 'w-1.5 h-1.5 rounded-sm border border-text-muted',
  overdue: 'w-1.5 h-1.5 rounded-sm bg-warning',
}

function dayMarks(entries: CalendarEntry[]): MarkShape[] {
  return entries.slice(0, 3).map((entry) => {
    if (entry.status === 'overdue') return 'overdue'
    if (entry.kind === 'transaction' || entry.kind === 'transfer') return 'done'
    return 'pending'
  })
}

interface Props {
  /** The selected date (yyyy-MM-dd). */
  date: string
  /** The endpoint's rows for the grid's range, by date. */
  daysByDate: Map<string, CalendarDay>
  /** Select a day - writes the date param; Month view stays. */
  onPick: (dateIso: string) => void
  /** Previous/next month: the header arrows' handler, shared with the
   *  swipe. */
  onShift: (delta: number) => void
}

/** The phone Month view (under 640px): a 7-column grid of day numbers
 *  with up to three mini marks under each, and no weekday header (the
 *  month identity lives in the header's range label). Tapping a day
 *  selects it in place - the selected day's list renders below the grid,
 *  so a phone never leaves Month to read a day. A horizontal swipe steps
 *  the month on coarse pointers, through the same onShift the header
 *  arrows call. */
export default function CompactMonth({ date, daysByDate, onPick, onShift }: Props) {
  const { t } = useTranslation('calendar')
  const { language } = useLanguage()
  const { calendarStartDay } = useUserPreferences()
  const isTouch = useIsTouch()
  const locale = getDateLocale(language)
  const grid = monthGrid(date, calendarStartDay)
  // The compact grid's cells are plain buttons (no links inside), but
  // pointer capture stays off: a drag ending on a button must not retarget
  // that button's trailing tap (the hook's call-site contract).
  const stepDrag = useHorizontalStepDrag({
    onStep: (dir) => onShift(dir),
    enabled: isTouch,
    pointerCapture: false,
  })

  return (
    <div role="group" aria-label={t('compactMonthAria')} {...stepDrag} className="grid grid-cols-7 gap-1 touch-pan-y">
      {grid.map((iso) => {
        const day = daysByDate.get(iso)
        const marks = dayMarks(day?.entries ?? [])
        const inMonth = iso.slice(0, 7) === date.slice(0, 7)
        const selected = iso === date
        return (
          <button
            key={iso}
            type="button"
            onClick={() => onPick(iso)}
            aria-label={calendarDayAccessibleName(iso, day?.entries ?? [], locale, t)}
            aria-current={iso === todayIsoDate() ? 'date' : undefined}
            className={
              'flex flex-col items-center justify-center gap-1 h-11 rounded-sm border transition-colors ' +
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ' +
              (selected ? 'border-primary bg-surface-hover' : 'border-transparent hover:bg-surface-hover')
            }
          >
            <span className={`text-xs font-mono tabular-nums leading-none ${inMonth ? 'text-text' : 'text-text-muted'}`}>
              {Number(iso.slice(8, 10))}
            </span>
            <span className="flex items-center gap-0.5 h-1.5">
              {marks.map((shape, i) => (
                <span key={i} aria-hidden="true" className={MARK_CLASS[shape]} />
              ))}
            </span>
          </button>
        )
      })}
    </div>
  )
}
