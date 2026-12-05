import CalendarDayList from '../components/calendar/CalendarDayList'
import CalendarHeader from '../components/calendar/CalendarHeader'
import { useCalendar } from '../hooks/useCalendar'
import { useCalendarParams } from '../hooks/useCalendarParams'
import { useUserPreferences } from '../contexts/UserPreferencesContext'
import { rangeFor } from '../utils/calendarGrid'

/** The /calendar page: view and focused date live in the URL, the data
 *  covers exactly the range the visible view names, and the Day view
 *  lists that day's entries grouped with its totals in words. */
export default function CalendarPage() {
  const { view, date, setView, setDate, shift, goToday } = useCalendarParams()
  const { calendarStartDay } = useUserPreferences()
  const { from, to } = rangeFor(view, date, calendarStartDay)
  const { data, isLoading, isError } = useCalendar({ from, to, layers: null })

  // Every date of the range has a row in the response (empty included),
  // so the focused day's list is a plain lookup - no client-side date
  // math, and an out-of-range date simply finds nothing while the new
  // range is in flight.
  const focusedDay = data?.days.find((day) => day.date === date)

  return (
    <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
      <CalendarHeader
        view={view}
        date={date}
        onViewChange={setView}
        onShift={shift}
        onToday={goToday}
        onDatePick={setDate}
      />
      {/* The Day list. The Month grid and the Week columns land with their
          own tasks; until then every view resolves to the focused day's
          list, so no URL the header can produce renders a blank page. */}
      <CalendarDayList
        date={date}
        day={focusedDay}
        overdue={data?.overdue ?? null}
        isLoading={isLoading}
        isError={isError}
      />
    </div>
  )
}
