// Calendar grid math for /calendar: the day lists behind the three views
// (a month view is 5-6 whole weeks, a week is 7 days, a day is itself),
// the range those lists cover, and the Previous/Next date stepping. All
// values are local dates as yyyy-MM-dd, the same shape utils/dates.ts
// owns - these helpers build on it and never cross into UTC.

import { addDays, differenceInCalendarDays, parseISO } from 'date-fns'
import { toIsoDate, weekRange } from './dates'
import type { CalendarEntry, CalendarViewValue } from '../types'

/** The ISO days of `fromIso`'s week (7 days, the week utils/dates.ts
 *  weekRange puts around the date).
 *
 * Worked examples (docblock examples are the review contract - no
 * test file pins these examples):
 *   weekDays('2026-12-18', 1) starts at '2026-12-14'  // Friday, weeks start Monday
 *   weekDays('2026-12-18', 7) starts at '2026-12-13'  // same day, weeks start Sunday
 */
export function weekDays(dateIso: string, startDay: number): string[] {
  const { from } = weekRange(parseISO(dateIso), startDay)
  return Array.from({ length: 7 }, (_, i) => toIsoDate(addDays(parseISO(from), i)))
}

/** The ISO days of the calendar-month grid around `dateIso`: whole weeks
 *  from the week holding the 1st through the week holding the month's
 *  last day - five or six weeks, at most 42 days (the calendar
 *  endpoint's range cap).
 *
 * Worked examples (startDay 1 = Monday unless noted):
 *   monthGrid('2026-09-18', 1) === 35 days from '2026-08-31' to '2026-10-04'
 *     (Sep 1 is a Tuesday, Sep 30 a Wednesday)
 *   monthGrid('2026-08-01', 7) === 42 days from '2026-07-26' to '2026-09-05'
 *     (Aug 1 2026 is a Saturday, Aug 31 a Monday; Sunday weeks)
 */
export function monthGrid(dateIso: string, startDay: number): string[] {
  const date = parseISO(dateIso)
  const firstOfMonth = new Date(date.getFullYear(), date.getMonth(), 1)
  const lastOfMonth = new Date(date.getFullYear(), date.getMonth() + 1, 0)
  const { from } = weekRange(firstOfMonth, startDay)
  const { to } = weekRange(lastOfMonth, startDay)
  const count = differenceInCalendarDays(parseISO(to), parseISO(from)) + 1
  return Array.from({ length: count }, (_, i) => toIsoDate(addDays(parseISO(from), i)))
}

/** The local date range the given view covers around `dateIso` - the
 *  window to request from the calendar endpoint.
 *
 * Worked examples (startDay 1 = Monday):
 *   rangeFor('day', '2026-09-07', 1)   === { from: '2026-09-07', to: '2026-09-07' }
 *   rangeFor('week', '2026-09-07', 1)  === { from: '2026-09-07', to: '2026-09-13' }
 *   rangeFor('month', '2026-09-18', 1) === { from: '2026-08-31', to: '2026-10-04' }
 */
export function rangeFor(view: CalendarViewValue, dateIso: string, startDay: number): { from: string; to: string } {
  if (view === 'day') return { from: dateIso, to: dateIso }
  if (view === 'week') return weekRange(parseISO(dateIso), startDay)
  const grid = monthGrid(dateIso, startDay)
  return { from: grid[0], to: grid[grid.length - 1] }
}

/** The focused date `delta` steps away, by the view's unit: a day, a
 *  week or a calendar month. Month steps clamp the day to the target
 *  month's length (Jan 31 steps to Feb 28), so the focused date stays
 *  inside the month the label names.
 *
 * Worked examples:
 *   shiftDate('2026-11-30', 'day', 1)     === '2026-12-01'
 *   shiftDate('2026-11-01', 'week', -1)   === '2026-10-25'
 *   shiftDate('2026-12-31', 'month', 1)   === '2027-01-31'
 *   shiftDate('2026-01-31', 'month', 1)   === '2026-02-28'
 *   shiftDate('2028-01-31', 'month', 1)   === '2028-02-29'  // leap year
 */
export function shiftDate(dateIso: string, view: CalendarViewValue, delta: number): string {
  const date = parseISO(dateIso)
  if (view !== 'month') {
    return toIsoDate(addDays(date, view === 'week' ? delta * 7 : delta))
  }
  const target = new Date(date.getFullYear(), date.getMonth() + delta, 1)
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()
  return toIsoDate(new Date(target.getFullYear(), target.getMonth(), Math.min(date.getDate(), lastDay)))
}

/** Exact zero test for a money string of any decimal shape ('0.00',
 *  '0', '-0.00') - a plain comparison against '0.00' would miss the
 *  sign-prefixed and short forms, and a float parse may not survive a
 *  17-digit Decimal. Totals figures decide their own visibility with
 *  this, never arithmetic. */
export function isZeroAmount(value: string): boolean {
  return /^0(\.0+)?$/.test(value.replace(/^-/, ''))
}

/** One multi-day entry laid out in a week row: a horizontal bar. */
export interface CalendarLaneBar {
  entry: CalendarEntry
  /** Lane index (0 = the row closest to the day numbers). */
  lane: number
  /** 0-based column of the bar's first visible day in the week. */
  startCol: number
  /** Visible length in days after clipping to the week. */
  spanDays: number
}

/** One week row's layout: the entries that span days as bars in lanes,
 *  every other entry as chips grouped by date. */
export interface CalendarWeekLayout {
  bars: CalendarLaneBar[]
  /** Single-day entries per date, in the endpoint's order. */
  chipsByDate: Record<string, CalendarEntry[]>
}

/** Lay one week row out: each entry that spans days becomes one bar in
 *  the first lane free across its visible days (lanes stack above the
 *  single-day chips), clipped to the week it lands in; every other entry
 *  stays a chip on its own day. Entries are lane-sorted by start date so
 *  an earlier-starting bar claims the first lane before a later bar
 *  crossing it. All date arguments are local yyyy-MM-dd strings, compared
 *  lexically - the same shape every other helper here owns.
 *
 * Worked examples (docblock examples are the review contract - no
 * test file pins these examples; week = Mon 2026-03-02 .. Sun 2026-03-08):
 *   entries [span 03-02..03-04, span 03-03..03-05, single 03-04,
 *   span 02-25..03-01, span 03-06..03-10] lay out as
 *   -> bars: 03-02..03-04 at { lane 0, col 0, span 3 }, 03-03..03-05 at
 *      { lane 1, col 1, span 3 } (lane 0 is busy on cols 1-2), and
 *      03-06..03-10 clipped to { lane 0, col 4, span 3 } (lane 0 is free
 *      there); the 02-25..03-01 entry ends before the week and drops out.
 *   -> chips: { '2026-03-04': [the single entry] }.
 */
export function layoutLanes(entries: CalendarEntry[], weekStart: string): CalendarWeekLayout {
  const weekEnd = toIsoDate(addDays(parseISO(weekStart), 6))
  const bars: CalendarLaneBar[] = []
  const chipsByDate: Record<string, CalendarEntry[]> = {}
  const ordered = [...entries].sort((a, b) =>
    a.start_date < b.start_date ? -1 : a.start_date > b.start_date ? 1 : 0,
  )
  for (const entry of ordered) {
    if (entry.start_date === entry.end_date) {
      if (entry.start_date >= weekStart && entry.start_date <= weekEnd) {
        const day = chipsByDate[entry.start_date]
        if (day) day.push(entry)
        else chipsByDate[entry.start_date] = [entry]
      }
      continue
    }
    const start = entry.start_date > weekStart ? entry.start_date : weekStart
    const end = entry.end_date < weekEnd ? entry.end_date : weekEnd
    if (start > end) continue
    const startCol = differenceInCalendarDays(parseISO(start), parseISO(weekStart))
    const spanDays = differenceInCalendarDays(parseISO(end), parseISO(start)) + 1
    // First lane with no bar overlapping [startCol, startCol + spanDays).
    let lane = 0
    while (
      bars.some(
        (bar) => bar.lane === lane && bar.startCol < startCol + spanDays && startCol < bar.startCol + bar.spanDays,
      )
    ) {
      lane += 1
    }
    bars.push({ entry, lane, startCol, spanDays })
  }
  return { bars, chipsByDate }
}
