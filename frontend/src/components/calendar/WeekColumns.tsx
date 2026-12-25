import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { CalendarDays } from 'lucide-react'
import { addDays, format, parseISO } from 'date-fns'
import { getDateLocale } from '../../i18n/dateLocales'
import { useLanguage } from '../../i18n/LanguageContext'
import { useUserPreferences } from '../../contexts/UserPreferencesContext'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { usePermissions } from '../../hooks/usePermissions'
import { useHorizontalStepDrag } from '../../hooks/useHorizontalStepDrag'
import EmptyState from '../common/EmptyState'
import CalendarAddMenu from './CalendarAddMenu'
import EntryChip from './EntryChip'
import { calendarDayAccessibleName } from './MonthGrid'
import { isZeroAmount, layoutLanes, weekDays } from '../../utils/calendarGrid'
import { todayIsoDate, toIsoDate } from '../../utils/dates'
import { formatAmount } from '../../utils/format'
import type { CalendarEntryActions } from '../../hooks/useCalendarPlannedActions'
import type { CalendarDay, CalendarDayTotals } from '../../types'

// A day's per-currency figures in words, actuals first, then the pending
// plans, then the forecast; an exactly zero figure (exact string test -
// totals decide their own visibility, never arithmetic on parsed floats)
// is left out. Mirrors CalendarDayList's phrase builder - the second
// consumer of the same shape; extract to a shared util when a third
// consumer needs it.
const TOTAL_FIGURES = [
  { key: 'spent', labelKey: 'totals.spent' },
  { key: 'received', labelKey: 'totals.received' },
  { key: 'to_pay', labelKey: 'totals.toPay' },
  { key: 'to_receive', labelKey: 'totals.toReceive' },
  { key: 'forecast', labelKey: 'totals.forecast' },
] as const

interface TotalsLine {
  currency: string
  parts: Array<{ label: string; amount: string }>
}

// The column's "+": a 24px square in the day header's top-right corner,
// hidden below the desktop band. Hover and focus reveal it in the other
// columns; on a touch pointer only the selected column's "+" exists -
// hover reveals do not exist there, and an invisible button would still
// intercept the header's taps.
const COLUMN_ADD_CLASS =
  'hidden lg:flex w-6 h-6 pointer-coarse:w-11 pointer-coarse:h-11 items-center justify-center rounded-sm text-text-muted hover:text-text hover:bg-surface-hover transition-colors ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'
const COLUMN_ADD_REVEAL_CLASS =
  COLUMN_ADD_CLASS +
  ' opacity-0 group-hover/colhead:opacity-100 group-focus-within/colhead:opacity-100 focus-visible:opacity-100'

// Pure phrase builder over the owning namespace's translator (the
// bookmark-summary precedent), so the component stays a renderer.
function describeDayTotals(
  totals: Record<string, CalendarDayTotals>,
  t: TFunction<'calendar', undefined>,
): TotalsLine[] {
  const lines: TotalsLine[] = []
  for (const [currency, figures] of Object.entries(totals)) {
    const parts = TOTAL_FIGURES
      .filter(({ key }) => !isZeroAmount(figures[key]))
      .map(({ key, labelKey }) => ({ label: t(labelKey), amount: formatAmount(figures[key]) }))
    if (parts.length > 0) lines.push({ currency, parts })
  }
  return lines
}

/** Clamp an ISO date into the visible week so arrow keys stop at the
 *  edges instead of walking into a week that is not on screen. */
function clampIso(iso: string, min: string, max: string): string {
  if (iso < min) return min
  if (iso > max) return max
  return iso
}

interface Props {
  /** The focused date (yyyy-MM-dd) - anchors the week, highlights its
   *  column and seeds the roving keyboard focus. */
  date: string
  /** The endpoint's rows for the week's range, by date. */
  daysByDate: Map<string, CalendarDay>
  /** Open a day in the Day view - the week has no side panel, so this is
   *  the "Show all" path when even the request's per-day cap leaves
   *  entries out, and the keyboard's Enter path. */
  onOpenDay: (dateIso: string) => void
  /** Previous/next week: the header arrows' handler, shared with the
   *  grid's swipe. */
  onShift: (delta: number) => void
  isError: boolean
  /** The page's entry actions for the chips' pay/move menus. */
  actions?: CalendarEntryActions
}

/** The whole-week view (640px and up): seven columns headed by weekday
 *  and date, the week's multi-day entries as bars in lanes above them,
 *  every other entry as a chip under its day's column, and the day's
 *  per-currency totals pinned to the column bottom. role="grid" keyboard
 *  support: arrows move the roving focus between days, Enter opens the
 *  focused day, PageUp/PageDown change the week. A horizontal swipe steps
 *  the week on coarse pointers, through the same onShift the header
 *  arrows call. */
export default function WeekColumns({ date, daysByDate, onOpenDay, onShift, isError, actions }: Props) {
  const { t } = useTranslation('calendar')
  const { language } = useLanguage()
  const { calendarStartDay } = useUserPreferences()
  const { canWrite } = usePermissions()
  const isTouch = useIsTouch()
  const gridRef = useRef<HTMLDivElement>(null)
  // One-shot flag: the PageUp/PageDown handler arms it, the effect below
  // consumes it once the week shift has committed. A plain ref keeps the
  // effect free of state writes.
  const pendingShiftFocusRef = useRef(false)
  const locale = getDateLocale(language)
  const today = todayIsoDate()

  const days = weekDays(date, calendarStartDay)
  // The header names each day's weekday in order - the week always
  // starts on the configured week start day.
  const weekdayNames = days.map((iso) => format(parseISO(iso), 'EEE', { locale }))

  const weekEntries = days.flatMap((iso) => daysByDate.get(iso)?.entries ?? [])
  const { bars, chipsByDate } = layoutLanes(weekEntries, days[0])
  const laneCount = bars.reduce((max, bar) => Math.max(max, bar.lane + 1), 0)
  const lanes = Array.from({ length: laneCount }, (_, lane) => bars.filter((bar) => bar.lane === lane))

  // Roving tabindex seed. It follows the page's focused date (URL writes
  // from the header, the picker or a swipe) and otherwise stays where
  // the arrows left it: a prev-value render-adjust, loop-safe because
  // the latch equals `date` after the pass that copies it.
  const [focusedIso, setFocusedIso] = useState(date)
  const [prevDate, setPrevDate] = useState(date)

  // PageUp/PageDown hand focus to the new week's seeded cell, the one the
  // render-adjust below pins tabIndex 0 on. The handler fires before the
  // shift commits, so the target node only exists by the time this effect
  // runs - it re-runs on every seed move and no-ops while the flag is
  // unarmed (arrows move the seed too). Clearing the flag before focusing
  // keeps StrictMode's double run idempotent.
  useEffect(() => {
    if (!pendingShiftFocusRef.current) return
    pendingShiftFocusRef.current = false
    gridRef.current?.querySelector<HTMLElement>(`[data-date="${focusedIso}"]`)?.focus()
  }, [focusedIso])

  if (date !== prevDate) {
    setPrevDate(date)
    setFocusedIso(date)
  }

  // Coarse pointers only - fine pointers have the header chevrons. The
  // columns wrap record links, so pointer capture stays off: capture
  // would retarget the children's taps' clicks here.
  const stepDrag = useHorizontalStepDrag({
    onStep: (dir) => onShift(dir),
    enabled: isTouch,
    pointerCapture: false,
  })

  const handleCellKeyDown = (e: KeyboardEvent<HTMLDivElement>, cellIso: string) => {
    // A focused chip keeps its native keys; only the cell itself navigates.
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter') {
      onOpenDay(cellIso)
      return
    }
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      onShift(e.key === 'PageUp' ? -1 : 1)
      // The week swap remounts the grid's cells, so the seeded cell of the
      // new week does not exist yet - the effect above hands focus to it
      // once the swap commits. Focusing here would park on this keyless
      // container, where every key except another Page press is dead.
      pendingShiftFocusRef.current = true
      return
    }
    const delta = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    if (delta === 0) return
    e.preventDefault()
    const next = clampIso(toIsoDate(addDays(parseISO(cellIso), delta)), days[0], days[6])
    setFocusedIso(next)
    // Every cell of the week is already mounted, so the target node
    // exists in the same commit this handler runs in.
    gridRef.current?.querySelector<HTMLElement>(`[data-date="${next}"]`)?.focus()
  }

  if (isError) {
    return (
      <EmptyState
        message={t('loadFailed')}
        icon={<CalendarDays size={48} strokeWidth={1.5} className="text-text-muted/30" />}
      />
    )
  }

  return (
    <div
      ref={gridRef}
      role="grid"
      aria-label={t('weekColumnsAria')}
      tabIndex={-1}
      {...stepDrag}
      className="grid grid-cols-7 gap-px bg-border touch-pan-y outline-hidden"
    >
      <div role="row" className="contents">
        {days.map((iso, i) => (
          <div
            role="columnheader"
            key={iso}
            className="bg-surface relative group/colhead flex flex-col items-center gap-0.5 px-1 py-1.5"
          >
            {canWrite && (!isTouch || iso === date) && (
              // The wrapper carries the corner position: the menu's own box
              // is relative, so the button cannot reach the header cell.
              <div className="absolute right-0.5 top-0.5">
                <CalendarAddMenu date={iso} className={iso === date ? COLUMN_ADD_CLASS : COLUMN_ADD_REVEAL_CLASS} />
              </div>
            )}
            <span className="text-[10px] font-medium uppercase tracking-wider text-text-muted">
              {weekdayNames[i]}
            </span>
            <span
              className={
                'inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1 rounded-sm text-[11px] font-mono tabular-nums leading-none ' +
                (iso === today ? 'border border-text font-medium text-text' : 'text-text')
              }
            >
              {Number(iso.slice(8, 10))}
            </span>
          </div>
        ))}
      </div>
      {lanes.length > 0 && (
        // The lane strip hosts the week's multi-day bars above the
        // single-day chips, one row per occupied lane. aria-hidden: the
        // entries still announce through their days' cell names, and a
        // plain strip would break the row/cell tree for assistive tech.
        // Mirrors MonthGrid's strip (same bar rendering, same inner
        // column tracks) - the second consumer of that shape; extract to
        // a shared component when a third needs it.
        <div aria-hidden="true" className="col-span-full bg-surface flex flex-col gap-px p-1">
          {lanes.map((laneBars, lane) => (
            <div key={lane} className="grid grid-cols-7 gap-px">
              {laneBars.map((bar) => {
                const overdue = bar.entry.status === 'overdue'
                return (
                  <div
                    key={`${bar.entry.kind}-${bar.entry.id}`}
                    style={{ gridColumn: `${bar.startCol + 1} / span ${bar.spanDays}` }}
                    className={
                      'flex items-center gap-1 min-w-0 h-4 px-1 rounded-sm text-[10px] border border-border bg-surface ' +
                      (bar.entry.kind === 'forecast' ? 'border-dashed' : '')
                    }
                  >
                    <span
                      className={`flex-1 min-w-[2rem] truncate text-left ${overdue ? 'text-warning-text' : 'text-text'}`}
                    >
                      {bar.entry.name}
                    </span>
                    <span
                      className={`shrink-0 font-mono tabular-nums whitespace-nowrap ${overdue ? 'text-warning-text' : 'text-text-muted'}`}
                    >
                      {formatAmount(bar.entry.amount)} {bar.entry.currency_code}
                    </span>
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      )}
      <div role="row" className="contents">
        {days.map((iso) => {
          const day = daysByDate.get(iso)
          const chips = chipsByDate[iso] ?? []
          const totals = describeDayTotals(day?.totals ?? {}, t)
          return (
            <div
              role="gridcell"
              key={iso}
              data-date={iso}
              aria-label={calendarDayAccessibleName(iso, day?.entries ?? [], locale, t)}
              aria-selected={iso === date || undefined}
              aria-current={iso === today ? 'date' : undefined}
              tabIndex={focusedIso === iso ? 0 : -1}
              onKeyDown={(e) => handleCellKeyDown(e, iso)}
              className={
                'flex flex-col items-stretch gap-1 p-1 min-w-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus ' +
                (iso === date ? 'bg-surface-hover' : 'bg-surface')
              }
            >
              <div className="@container flex flex-col gap-1 min-w-0">
                {chips.map((entry) => (
                  <EntryChip key={`${entry.kind}-${entry.id}`} entry={entry} actions={actions} />
                ))}
                {(day?.more ?? 0) > 0 && (
                  // The request's per-day cap left entries out - the Day
                  // view shows the day's full list.
                  <button
                    type="button"
                    onClick={() => onOpenDay(iso)}
                    className="text-left text-[10px] text-text-muted rounded-sm hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                  >
                    {t('showAll')}
                  </button>
                )}
              </div>
              {totals.length > 0 && (
                <div className="mt-auto border-t border-border pt-1 flex flex-col gap-1">
                  {totals.map((line) => (
                    <div key={line.currency}>
                      <p className="text-[9px] font-mono uppercase tracking-wider text-text-muted">
                        {line.currency}
                      </p>
                      {line.parts.map((part) => (
                        <p key={part.label} className="text-[10px] leading-tight text-text-muted">
                          {part.label} <span className="font-mono tabular-nums text-text">{part.amount}</span>
                        </p>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
