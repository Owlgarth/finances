// The /calendar URL state: view (month/week/day) and the focused date.
// Reads compose in one direction - an explicit URL param wins, otherwise
// the saved calendar view from the member-settings blob, otherwise the
// built-in (Month, today's local date). Every write happens in a handler
// and emits BOTH params, so the URL always describes exactly what is on
// screen; nothing writes the URL from an effect, and a reload of a bare
// /calendar resolves the same view the user left saved.

import { useSearchParams } from 'react-router-dom'
import { todayIsoDate } from '../utils/dates'
import { normalizeCalendarPage } from '../utils/pageDefaults'
import { shiftDate } from '../utils/calendarGrid'
import { useWorkspaceSettings } from './useWorkspaceSettings'
import type { CalendarViewValue } from '../types'

const VIEW_OPTIONS: readonly CalendarViewValue[] = ['month', 'week', 'day']

// The date param's shape. Anything else (a truncated value, prose) renders
// as today and self-heals on the next write - the same degrade-and-keep
// discipline the list pages apply to garbage enum params.
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export interface CalendarParams {
  view: CalendarViewValue
  /** The focused date as a local yyyy-MM-dd string. */
  date: string
  setView: (view: CalendarViewValue) => void
  setDate: (date: string) => void
  /** Focus a date in the Day view - the grid's day-open path below
   *  1024px. One handler, one write: the separate setView/setDate pair
   *  each read the other's render-time value, so composing them would
   *  emit a stale half of the pair. */
  openDayView: (date: string) => void
  /** Move the focused date one view-unit back (delta -1) or forward (+1). */
  shift: (delta: number) => void
  /** Focus today's local date, keeping the view. */
  goToday: () => void
}

export function useCalendarParams(): CalendarParams {
  const [searchParams, setSearchParams] = useSearchParams()
  const { data: settings } = useWorkspaceSettings()
  const saved = normalizeCalendarPage(settings?.calendar)

  const rawView = searchParams.get('view')
  const view = VIEW_OPTIONS.find((option) => option === rawView) ?? saved.view ?? 'month'
  const rawDate = searchParams.get('date')
  const date = rawDate !== null && ISO_DATE_PATTERN.test(rawDate) ? rawDate : todayIsoDate()

  const write = (nextView: CalendarViewValue, nextDate: string) => {
    // The functional form preserves every other param (the Show menu and
    // filter facets join later); replace keeps the calendar's own moves
    // out of history so Back leaves the page in one press.
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.set('view', nextView)
      next.set('date', nextDate)
      return next
    }, { replace: true })
  }

  return {
    view,
    date,
    setView: (nextView) => write(nextView, date),
    setDate: (nextDate) => write(view, nextDate),
    openDayView: (nextDate) => write('day', nextDate),
    shift: (delta) => write(view, shiftDate(date, view, delta)),
    goToday: () => write(view, todayIsoDate()),
  }
}
