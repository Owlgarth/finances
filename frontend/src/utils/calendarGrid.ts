// Calendar grid math for /calendar: the day lists behind the three views
// (a month view is 5-6 whole weeks, a week is 7 days, a day is itself),
// the range those lists cover, and the Previous/Next date stepping. All
// values are local dates as yyyy-MM-dd, the same shape utils/dates.ts
// owns - these helpers build on it and never cross into UTC.

import { addDays, differenceInCalendarDays, parseISO } from 'date-fns'
import { toIsoDate, weekRange } from './dates'
import type { CalendarViewValue } from '../types'

/** The ISO days of `fromIso`'s week (7 days, the week utils/dates.ts
 *  weekRange puts around the date).
 *
 * Worked examples (docblock examples are the review contract - the
 * frontend has no test runner):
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
