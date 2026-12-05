import { useState } from 'react'
import { CalendarDays } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import CalendarDayList from '../components/calendar/CalendarDayList'
import CalendarHeader from '../components/calendar/CalendarHeader'
import CompactMonth from '../components/calendar/CompactMonth'
import MonthGrid from '../components/calendar/MonthGrid'
import WeekAgenda from '../components/calendar/WeekAgenda'
import WeekColumns from '../components/calendar/WeekColumns'
import DatePicker from '../components/DatePicker'
import EmptyState from '../components/common/EmptyState'
import { useCalendar } from '../hooks/useCalendar'
import { useCalendarParams } from '../hooks/useCalendarParams'
import { useCalendarPlannedActions, type CalendarEntryActions } from '../hooks/useCalendarPlannedActions'
import { useBreakpoint, useIsTouch } from '../hooks/useBreakpoint'
import { useHorizontalStepDrag } from '../hooks/useHorizontalStepDrag'
import { useUserPreferences } from '../contexts/UserPreferencesContext'
import { rangeFor, shiftDate } from '../utils/calendarGrid'
import { todayIsoDate } from '../utils/dates'
import type { CalendarDay, CalendarEntry } from '../types'

/** The /calendar page: view and focused date live in the URL, and the
 *  data covers exactly the range the visible view names. Month renders
 *  the whole-month grid from 640px and the compact month below that, with
 *  the focused day's list beside the grid in a side panel at 1024px and
 *  up, or under the compact grid on a phone; Week renders seven day
 *  columns from 640px and a day strip above the week's agenda below
 *  that; Day resolves to the focused day's list. */
export default function CalendarPage() {
  const { t } = useTranslation('calendar')
  const { view, date, setView, setDate, openDayView, shift, goToday } = useCalendarParams()
  const { calendarStartDay } = useUserPreferences()
  const { isDesktop } = useBreakpoint()
  const isTouch = useIsTouch()
  const { from, to } = rangeFor(view, date, calendarStartDay)
  const { data, isLoading, isError } = useCalendar({ from, to, layers: null })

  // The entry actions the chips, rows and the grid's drag share. "Move to
  // date..." opens the page's one shared date picker below - every menu
  // on the page feeds it, so no chip or row hosts a picker of its own.
  const planned = useCalendarPlannedActions()
  const [movePickerOpen, setMovePickerOpen] = useState(false)
  const [moveEntry, setMoveEntry] = useState<CalendarEntry | null>(null)
  const actions: CalendarEntryActions = {
    markPaid: planned.markPaid,
    moveTo: planned.moveTo,
    pending: planned.pending,
    openMovePicker: (entry) => {
      setMoveEntry(entry)
      setMovePickerOpen(true)
    },
  }

  // Every date of the range has a row in the response (empty included),
  // so the grids and the focused day's list are plain lookups - no
  // client-side date math, and an out-of-range date simply finds nothing
  // while the new range is in flight.
  const daysByDate = new Map<string, CalendarDay>((data?.days ?? []).map((day) => [day.date, day]))
  const focusedDay = daysByDate.get(date)

  // Opening a day from the month grid: at 1024px and up the focused day's
  // list is the side panel, so the write stays in Month; below it the Day
  // view shows the day. The tier fork lives inside the handler - a render
  // branch would unmount and remount the grid across the 1024px crossing.
  const openDay = (iso: string) => {
    if (isDesktop) setDate(iso)
    else openDayView(iso)
  }

  // The day list is a swipe surface: one sideways drag steps the focused
  // day, through the same handler shape the header arrows use. Coarse
  // pointers only, and capture stays off - the list wraps record links
  // whose taps a captured drag would retarget.
  const dayListDrag = useHorizontalStepDrag({
    onStep: (dir) => setDate(shiftDate(date, 'day', dir)),
    enabled: isTouch,
    pointerCapture: false,
  })

  const dayList = (
    <CalendarDayList
      date={date}
      day={focusedDay}
      overdue={data?.overdue ?? null}
      isLoading={isLoading}
      isError={isError}
      actions={actions}
    />
  )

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
      {/* The move picker: one shared date picker for every "Move to
          date..." menu on the page. The hidden input is the trigger the
          menu actuates; the wrapper consumes Escape while it is open,
          because a display:none input cannot hear it (the same shape the
          header's picker rides on). A pick moves the entry; closing any
          other way clears it. */}
      <div
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || !movePickerOpen) return
          e.preventDefault()
          e.stopPropagation()
          setMovePickerOpen(false)
        }}
      >
        <DatePicker
          value={moveEntry?.start_date ?? todayIsoDate()}
          onChange={(picked) => {
            if (moveEntry !== null) planned.moveTo(moveEntry, picked)
          }}
          open={movePickerOpen}
          onOpenChange={(open) => {
            setMovePickerOpen(open)
            if (!open) setMoveEntry(null)
          }}
          className="hidden"
          align="right"
        />
      </div>
      {view === 'month' ? (
        <div className="lg:flex lg:items-start lg:gap-4">
          <div className="min-w-0 lg:flex-1">
            {/* Two widths of one Month view, both CSS-gated and always
                mounted: a JS width branch would remount everything below
                it at each 640px crossing. */}
            <div className="hidden sm:block">
              <MonthGrid date={date} daysByDate={daysByDate} onOpenDay={openDay} onShift={shift} actions={actions} />
            </div>
            <div className="sm:hidden">
              <CompactMonth date={date} daysByDate={daysByDate} onPick={setDate} onShift={shift} />
              {/* The selected day's list sits under the compact grid on
                  phones; a swipe on it steps the focused day. */}
              <div {...dayListDrag} className="touch-pan-y mt-4">
                {dayList}
              </div>
            </div>
            {/* A load failure has no list surface of its own only in the
                tablet band - phones see it under the compact grid and
                1024px+ sees it in the side panel. */}
            {isError && (
              <div className="hidden sm:block lg:hidden">
                <EmptyState
                  message={t('loadFailed')}
                  icon={<CalendarDays size={48} strokeWidth={1.5} className="text-text-muted/30" />}
                />
              </div>
            )}
          </div>
          {/* The side panel: the focused day's list beside the grid at
              1024px and up. The slot owns the width once; the list fills
              it. */}
          <aside className="hidden lg:block lg:w-[340px] shrink-0">
            <div {...dayListDrag} className="touch-pan-y">
              {dayList}
            </div>
          </aside>
        </div>
      ) : view === 'week' ? (
        <>
          {/* Two widths of one Week view, both CSS-gated and always
              mounted (the month grid's rule): a JS width branch would
              remount everything below it at each 640px crossing. */}
          <div className="hidden sm:block">
            <WeekColumns
              date={date}
              daysByDate={daysByDate}
              isError={isError}
              onOpenDay={openDayView}
              onShift={shift}
              actions={actions}
            />
          </div>
          <div className="sm:hidden">
            <WeekAgenda
              date={date}
              daysByDate={daysByDate}
              overdue={data?.overdue ?? null}
              isError={isError}
              isLoading={isLoading}
              onShift={shift}
              actions={actions}
            />
          </div>
        </>
      ) : (
        <div {...dayListDrag} className="touch-pan-y">
          {dayList}
        </div>
      )}
    </div>
  )
}
