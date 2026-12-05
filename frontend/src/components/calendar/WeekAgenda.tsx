import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { CalendarDays } from 'lucide-react'
import { format, parseISO } from 'date-fns'
import type { Locale } from 'date-fns/locale'
import { getDateLocale } from '../../i18n/dateLocales'
import { useLanguage } from '../../i18n/LanguageContext'
import { useUserPreferences } from '../../contexts/UserPreferencesContext'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { useHorizontalStepDrag } from '../../hooks/useHorizontalStepDrag'
import EmptyState from '../common/EmptyState'
import CalendarAddMenu from './CalendarAddMenu'
import CalendarDayList from './CalendarDayList'
import { calendarDayAccessibleName } from './MonthGrid'
import { weekDays } from '../../utils/calendarGrid'
import { todayIsoDate } from '../../utils/dates'
import type { CalendarEntryActions } from '../../hooks/useCalendarPlannedActions'
import type { CalendarDay, CalendarEntry, CalendarOverdue } from '../../types'

// The strip's one mark under each day number: filled for done (a
// transaction or transfer), a ring for pending money (a plan or a
// forecast), the warning fill for overdue - the first entry's shape.
// Mirrors CompactMonth's up-to-three marks (the second consumer of that
// classifier); extract to a shared util when a third needs it.
type MarkShape = 'done' | 'pending' | 'overdue'

const MARK_CLASS: Record<MarkShape, string> = {
  done: 'w-1.5 h-1.5 rounded-sm bg-text-muted',
  pending: 'w-1.5 h-1.5 rounded-sm border border-text-muted',
  overdue: 'w-1.5 h-1.5 rounded-sm bg-warning',
}

function firstDayMark(entries: CalendarEntry[]): MarkShape | null {
  const first = entries[0]
  if (!first) return null
  if (first.status === 'overdue') return 'overdue'
  if (first.kind === 'transaction' || first.kind === 'transfer') return 'done'
  return 'pending'
}

/** One agenda day heading's text: an abbreviated weekday with a compact
 *  date straight from the date-fns locale - month names never come from
 *  a catalog - and the year only outside the current one, the same
 *  auto-year shape every single-date label in the app uses. */
function agendaDayHeading(iso: string, locale: Locale): string {
  return format(
    parseISO(iso),
    parseISO(iso).getFullYear() === new Date().getFullYear() ? 'EEE d MMM' : 'EEE d MMM y',
    { locale },
  )
}

interface Props {
  /** The focused date (yyyy-MM-dd) - the highlighted strip day. */
  date: string
  /** The endpoint's rows for the week's range, by date. */
  daysByDate: Map<string, CalendarDay>
  /** The overdue section - the today block renders it when the week
   *  holds today (the day list's own today gate decides). */
  overdue: CalendarOverdue | null
  /** Previous/next week: the header arrows' handler, shared with the
   *  agenda's swipe. */
  onShift: (delta: number) => void
  isLoading: boolean
  isError: boolean
  /** The page's entry actions for the day lists' rows' pay/move menus. */
  actions?: CalendarEntryActions
}

/** The phone Week view (under 640px): a strip of seven day buttons
 *  (weekday initial, date, one mark) above the agenda, which lists the
 *  week day by day under sticky day headings - each day reuses the day
 *  list's groups and totals words. Tapping a day in the strip scrolls
 *  the agenda to it. A horizontal swipe steps the week on coarse
 *  pointers, through the same onShift the header arrows call. */
export default function WeekAgenda({ date, daysByDate, overdue, onShift, isLoading, isError, actions }: Props) {
  const { t } = useTranslation('calendar')
  const { language } = useLanguage()
  const { calendarStartDay } = useUserPreferences()
  const isTouch = useIsTouch()
  const locale = getDateLocale(language)
  const today = todayIsoDate()

  const days = weekDays(date, calendarStartDay)

  // Day sections keyed by date, so a strip tap can scroll to its day.
  const sectionRefs = useRef(new Map<string, HTMLElement>())

  // The strip and the agenda are one swipe surface: one sideways drag
  // steps the week, vertical pans go to the browser (touch-pan-y on the
  // host). Coarse pointers only, and capture stays off - the agenda wraps
  // record links whose taps a captured drag would retarget.
  const stepDrag = useHorizontalStepDrag({
    onStep: (dir) => onShift(dir),
    enabled: isTouch,
    pointerCapture: false,
  })

  // An instant jump, never a smooth scroll - nothing in the app animates
  // movement it cannot gate on reduced motion. The day's sticky heading
  // pins to the viewport top as the section lands.
  const scrollToDay = (iso: string) => {
    sectionRefs.current.get(iso)?.scrollIntoView({ block: 'start' })
  }

  return (
    <section aria-label={t('weekAgendaAria')}>
      <div {...stepDrag} className="touch-pan-y">
        <div role="group" aria-label={t('weekStripAria')} className="grid grid-cols-7 gap-1 mb-4">
          {days.map((iso) => {
            const day = daysByDate.get(iso)
            const mark = firstDayMark(day?.entries ?? [])
            return (
              <button
                key={iso}
                type="button"
                onClick={() => scrollToDay(iso)}
                aria-label={calendarDayAccessibleName(iso, day?.entries ?? [], locale, t)}
                aria-current={iso === today ? 'date' : undefined}
                className={
                  'flex flex-col items-center justify-center gap-1 h-11 rounded-sm border transition-colors ' +
                  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ' +
                  (iso === date ? 'border-primary bg-surface-hover' : 'border-transparent hover:bg-surface-hover')
                }
              >
                <span className="text-[10px] leading-none text-text-muted">
                  {format(parseISO(iso), 'EEEEE', { locale })}
                </span>
                <span className="text-xs font-mono tabular-nums leading-none text-text">
                  {Number(iso.slice(8, 10))}
                </span>
                <span className="flex items-center gap-0.5 h-1.5">
                  {mark !== null && <span aria-hidden="true" className={MARK_CLASS[mark]} />}
                </span>
              </button>
            )
          })}
        </div>
        {isError ? (
          <EmptyState
            message={t('loadFailed')}
            icon={<CalendarDays size={48} strokeWidth={1.5} className="text-text-muted/30" />}
          />
        ) : isLoading ? (
          <div className="space-y-2" aria-hidden="true">
            {[0, 1, 2].map((row) => (
              <div key={row} className="h-8 bg-surface-muted rounded-sm animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="space-y-4">
            {days.map((iso) => {
              const day = daysByDate.get(iso)
              // A day with nothing of its own keeps just its heading -
              // the overdue section rides the today block's own list.
              const hasContent =
                (day?.entries.length ?? 0) > 0 ||
                (day?.more ?? 0) > 0 ||
                (iso === today && (overdue?.count ?? 0) > 0)
              return (
                <section
                  key={iso}
                  ref={(el) => {
                    if (el) sectionRefs.current.set(iso, el)
                    else sectionRefs.current.delete(iso)
                  }}
                >
                  {/* Sticky day heading: opaque surface masks the rows
                      scrolling beneath it, z-sticky keeps it under the
                      app's overlays and the bottom nav. */}
                  <h2
                    aria-current={iso === today ? 'date' : undefined}
                    className="sticky top-0 z-sticky bg-surface py-1.5 font-mono text-xs font-medium text-text"
                  >
                    {agendaDayHeading(iso, locale)}
                  </h2>
                  {hasContent ? (
                    <CalendarDayList date={iso} day={day} overdue={overdue} isLoading={false} actions={actions} />
                  ) : (
                    // An empty day keeps its one muted line, with the day's
                    // add "+" beside it - the day list's own empty state
                    // pairs the same two (the menu renders nothing for a
                    // viewer, who keeps the bare line).
                    <div className="flex items-start justify-between gap-2 py-2">
                      <p className="text-xs text-text-muted">{t('emptyDay')}</p>
                      <CalendarAddMenu date={iso} />
                    </div>
                  )}
                </section>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}
