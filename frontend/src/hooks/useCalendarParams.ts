// The /calendar URL state: view (month/week/day), the focused date, and
// the visible layers (`show`). Reads compose in one direction - an
// explicit URL param wins, otherwise the saved calendar view from the
// member-settings blob, otherwise the built-ins (Month, the default
// layers, today's local date). Every write happens in a handler: the
// view/date writes emit BOTH of their params, so the URL always describes
// exactly what is on screen; the layers toggle writes only `show`, since
// a layer change says nothing about the view or date and materializing
// them would pin the saved default into the URL through an unrelated
// click. Nothing writes the URL from an effect, and a reload of a bare
// /calendar resolves the view and layers the user left saved.

import { useSearchParams } from 'react-router-dom'
import { isIsoDate, todayIsoDate } from '../utils/dates'
import { CALENDAR_DEFAULT_LAYERS, normalizeCalendarPage, parseCalendarLayersParam } from '../utils/pageDefaults'
import { shiftDate } from '../utils/calendarGrid'
import { useWorkspaceSettings } from './useWorkspaceSettings'
import type { CalendarLayerValue, CalendarViewValue } from '../types'

const VIEW_OPTIONS: readonly CalendarViewValue[] = ['month', 'week', 'day']

export interface CalendarParams {
  view: CalendarViewValue
  /** The focused date as a local yyyy-MM-dd string. */
  date: string
  /** The entry layers on screen. An explicit `show=` param wins over the
   *  saved view; a PRESENT but empty `show=` is the user's explicit
   *  "nothing" - only an ABSENT param composes from the saved view. */
  layers: CalendarLayerValue[]
  setView: (view: CalendarViewValue) => void
  setDate: (date: string) => void
  /** Replace the visible layer set (the Show menu's write). */
  setLayers: (layers: CalendarLayerValue[]) => void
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
  // Presence is the signal, not truthiness: an empty `show=` parses to an
  // explicit empty set, and only an absent param falls through to the
  // saved layers, then to the built-in default.
  const rawShow = searchParams.get('show')
  const layers =
    rawShow !== null
      ? parseCalendarLayersParam(rawShow)
      : (saved.layers ?? [...CALENDAR_DEFAULT_LAYERS])
  const rawDate = searchParams.get('date')
  // Anything that is not a whole ISO date (truncated, prose) renders as
  // today and self-heals on the next write - the same degrade-and-keep
  // discipline the list pages apply to garbage enum params.
  const date = rawDate !== null && isIsoDate(rawDate) ? rawDate : todayIsoDate()

  const write = (nextView: CalendarViewValue, nextDate: string) => {
    // The functional form preserves every other param (the filter facets
    // and the layers' `show`); replace keeps the calendar's own moves out
    // of history so Back leaves the page in one press.
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.set('view', nextView)
      next.set('date', nextDate)
      return next
    }, { replace: true })
  }

  // The layers write sets ONLY `show`: an empty list writes the bare
  // `show=` (an explicit nothing) rather than deleting the param - deleted
  // would read as "follow the saved view" and resurrect the layers just
  // switched off on the next render.
  const writeLayers = (nextLayers: CalendarLayerValue[]) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.set('show', nextLayers.join(','))
      return next
    }, { replace: true })
  }

  return {
    view,
    date,
    layers,
    setView: (nextView) => write(nextView, date),
    setDate: (nextDate) => write(view, nextDate),
    setLayers: writeLayers,
    openDayView: (nextDate) => write('day', nextDate),
    shift: (delta) => write(view, shiftDate(date, view, delta)),
    goToday: () => write(view, todayIsoDate()),
  }
}
