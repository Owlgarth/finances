import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { addDays, format, parseISO } from 'date-fns'
import type { Locale } from 'date-fns/locale'
import { getDateLocale } from '../../i18n/dateLocales'
import { useLanguage } from '../../i18n/LanguageContext'
import { useUserPreferences } from '../../contexts/UserPreferencesContext'
import { useBreakpoint, useIsTouch } from '../../hooks/useBreakpoint'
import { usePermissions } from '../../hooks/usePermissions'
import { useHorizontalStepDrag } from '../../hooks/useHorizontalStepDrag'
import { useCalendarChipDrag } from '../../hooks/useCalendarChipDrag'
import type { CalendarEntryActions } from '../../hooks/useCalendarPlannedActions'
import { layoutLanes, monthGrid } from '../../utils/calendarGrid'
import { toIsoDate } from '../../utils/dates'
import { formatAmount } from '../../utils/format'
import DayCell from './DayCell'
import type { CalendarDay, CalendarEntry } from '../../types'

/** One day's accessible name for the grids: the locale-formatted date
 *  followed by the day's counts, phrased like the day list's groups
 *  (overdue, to pay, forecast, transactions - transfers count as the
 *  done group's members). The date words come from the date-fns locale,
 *  never a catalog, so the phrase builder composes around the formatted
 *  label instead of interpolating a month name into a catalog string. */
export function calendarDayAccessibleName(
  dateIso: string,
  entries: CalendarEntry[],
  locale: Locale,
  t: TFunction<'calendar', undefined>,
): string {
  const overdue = entries.filter((entry) => entry.status === 'overdue').length
  const toPay = entries.filter((entry) => entry.kind === 'planned' && entry.status !== 'overdue').length
  const forecasts = entries.filter((entry) => entry.kind === 'forecast').length
  const transactions = entries.filter((entry) => entry.kind === 'transaction' || entry.kind === 'transfer').length
  const counts: string[] = []
  if (overdue > 0) counts.push(t('cellCount.overdue', { count: overdue }))
  if (toPay > 0) counts.push(t('cellCount.toPay', { count: toPay }))
  if (forecasts > 0) counts.push(t('cellCount.forecast', { count: forecasts }))
  if (transactions > 0) counts.push(t('cellCount.transactions', { count: transactions }))
  const dateText = format(parseISO(dateIso), 'EEEE d MMMM', { locale })
  return `${dateText}: ${counts.length > 0 ? counts.join(', ') : t('cellEmpty')}`
}

/** Clamp an ISO date into the visible grid so arrow keys stop at the
 *  edges instead of walking into a month that is not on screen. */
function clampIso(iso: string, min: string, max: string): string {
  if (iso < min) return min
  if (iso > max) return max
  return iso
}

interface Props {
  /** The focused date (yyyy-MM-dd) - anchors the month and seeds the
   *  roving keyboard focus. */
  date: string
  /** The endpoint's rows for the grid's range, by date. */
  daysByDate: Map<string, CalendarDay>
  /** Open a day - the page decides side panel vs Day view. */
  onOpenDay: (dateIso: string) => void
  /** Previous/next month: the header arrows' handler, shared with the
   *  grid's swipe. */
  onShift: (delta: number) => void
  /** The page's entry actions: the chips' pay/move menus and the drop
   *  target of the grid's chip drag. */
  actions?: CalendarEntryActions
}

/** The whole-month grid (640px and up): a 7-column grid with weekday
 *  names from the calendar start day, five or six week rows of DayCells,
 *  and one lane strip per week row for entries that span days (bars in
 *  the first free lane, above the single-day chips). role="grid"
 *  keyboard support: arrows move the roving focus between days, Enter
 *  opens the focused day, PageUp/PageDown change the month. A horizontal
 *  swipe steps the month on coarse pointers, through the same onShift
 *  the header arrows call. At 1024px and up a pending planned chip can
 *  also be dragged with a mouse onto another day to move it. */
export default function MonthGrid({ date, daysByDate, onOpenDay, onShift, actions }: Props) {
  const { t } = useTranslation('calendar')
  const { language } = useLanguage()
  const { calendarStartDay } = useUserPreferences()
  const { isDesktop } = useBreakpoint()
  const { canWrite } = usePermissions()
  const isTouch = useIsTouch()
  const gridRef = useRef<HTMLDivElement>(null)
  // One-shot flag: the PageUp/PageDown handler arms it, the effect below
  // consumes it once the month shift has committed. A plain ref keeps the
  // effect free of state writes.
  const pendingShiftFocusRef = useRef(false)
  const locale = getDateLocale(language)

  const grid = monthGrid(date, calendarStartDay)
  const weeks: string[][] = []
  for (let i = 0; i < grid.length; i += 7) weeks.push(grid.slice(i, i + 7))
  // The header names one week's weekdays in order - the first row always
  // starts on the configured week start day.
  const weekdayNames = weeks[0].map((iso) => format(parseISO(iso), 'EEE', { locale }))

  // The grid's pending planned entries by chip key, for the chip drag.
  // `${kind}-${id}` is the key the chips render with and mirror in their
  // data attributes.
  const entryByKey = new Map<string, CalendarEntry>()
  for (const iso of grid) {
    for (const entry of daysByDate.get(iso)?.entries ?? []) {
      if (entry.kind === 'planned' && entry.status !== null) entryByKey.set(`${entry.kind}-${entry.id}`, entry)
    }
  }

  const chipDrag = useCalendarChipDrag({
    enabled: isDesktop && !isTouch && canWrite && actions !== undefined,
    entries: entryByKey,
    onDrop: (entry, toDate) => actions?.moveTo(entry, toDate),
  })

  // Roving tabindex seed. It follows the page's focused date (URL writes
  // from the header, the picker or a day tap) and otherwise stays where
  // the arrows left it: a prev-value render-adjust, loop-safe because the
  // latch equals `date` after the pass that copies it.
  const [focusedIso, setFocusedIso] = useState(date)
  const [prevDate, setPrevDate] = useState(date)

  // PageUp/PageDown hand focus to the new month's seeded cell, the one the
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
  // grid wraps record links and focusable cells, so pointer capture stays
  // off: capture would retarget the children's taps' clicks here.
  const stepDrag = useHorizontalStepDrag({
    onStep: (dir) => onShift(dir),
    enabled: isTouch,
    pointerCapture: false,
  })

  // Both gesture machines share the grid's pointer stream - the swipe
  // steps the month (coarse pointers), the chip drag moves entries (a
  // mouse) - so their handlers compose. A second object spread would
  // silently overwrite the first machine's handlers.
  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    stepDrag.onPointerDown(e)
    chipDrag.handlers.onPointerDown(e)
  }
  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    stepDrag.onPointerMove(e)
    chipDrag.handlers.onPointerMove(e)
  }
  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    stepDrag.onPointerUp(e)
    chipDrag.handlers.onPointerUp(e)
  }
  const handlePointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    stepDrag.onPointerCancel(e)
    chipDrag.handlers.onPointerCancel(e)
  }

  const handleCellKeyDown = (e: KeyboardEvent<HTMLDivElement>, cellIso: string) => {
    // A focused chip keeps its native keys; only the cell itself navigates.
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter') {
      onOpenDay(cellIso)
      return
    }
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      onShift(e.key === 'PageUp' ? -1 : 1)
      // The month swap remounts the grid's cells, so the seeded cell of the
      // new month does not exist yet - the effect above hands focus to it
      // once the swap commits. Focusing here would park on this keyless
      // container, where every key except another Page press is dead.
      pendingShiftFocusRef.current = true
      return
    }
    const delta =
      e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' ? -7 : e.key === 'ArrowDown' ? 7 : 0
    if (delta === 0) return
    e.preventDefault()
    const next = clampIso(toIsoDate(addDays(parseISO(cellIso), delta)), grid[0], grid[grid.length - 1])
    setFocusedIso(next)
    // Every cell of the current month is already mounted, so the target
    // node exists in the same commit this handler runs in.
    gridRef.current?.querySelector<HTMLElement>(`[data-date="${next}"]`)?.focus()
  }

  return (
    <div
      ref={gridRef}
      role="grid"
      aria-label={t('monthGridAria')}
      tabIndex={-1}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onDragStart={chipDrag.handlers.onDragStart}
      className={
        'grid grid-cols-7 gap-px bg-border touch-pan-y outline-hidden ' +
        // While a chip drag is live: no text selection under the pointer,
        // and the grabbing cursor reads the gesture's mode.
        (chipDrag.drag !== null ? 'select-none cursor-grabbing' : '')
      }
    >
      <div role="row" className="contents">
        {weekdayNames.map((name) => (
          <div
            role="columnheader"
            key={name}
            className="bg-surface px-1 py-1 text-center text-[10px] font-medium uppercase tracking-wider text-text-muted"
          >
            {name}
          </div>
        ))}
      </div>
      {weeks.map((week) => {
        const weekEntries = week.flatMap((iso) => daysByDate.get(iso)?.entries ?? [])
        const { bars, chipsByDate } = layoutLanes(weekEntries, week[0])
        const laneCount = bars.reduce((max, bar) => Math.max(max, bar.lane + 1), 0)
        const lanes = Array.from({ length: laneCount }, (_, lane) => bars.filter((bar) => bar.lane === lane))
        return (
          <div role="row" key={week[0]} className="contents">
            {lanes.length > 0 && (
              // The lane strip hosts the week's multi-day bars above the
              // single-day chips, one row per occupied lane. aria-hidden:
              // the entries still announce through their days' cell names
              // and the focused day's list, and a plain strip would break
              // the row/cell tree for assistive tech. Its inner columns
              // mirror the grid's own tracks (same 7 columns, same hairline
              // gap) so bars align with the cells below.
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
            {week.map((iso) => {
              const day = daysByDate.get(iso)
              return (
                <DayCell
                  key={iso}
                  dateIso={iso}
                  day={day}
                  chips={chipsByDate[iso] ?? []}
                  inMonth={iso.slice(0, 7) === date.slice(0, 7)}
                  selected={iso === date}
                  focused={iso === focusedIso}
                  name={calendarDayAccessibleName(iso, day?.entries ?? [], locale, t)}
                  onOpen={onOpenDay}
                  onKeyDown={handleCellKeyDown}
                  actions={actions}
                  dragArmed={chipDrag.enabled}
                  draggingKey={chipDrag.drag?.sourceKey ?? null}
                  dropTarget={chipDrag.drag !== null && chipDrag.drag.hoverIso === iso}
                />
              )
            })}
          </div>
        )
      })}
    </div>
  )
}
