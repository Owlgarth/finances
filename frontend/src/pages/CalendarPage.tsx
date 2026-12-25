import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CalendarDays, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import toast from 'react-hot-toast'
import CalendarDayList from '../components/calendar/CalendarDayList'
import CalendarHeader from '../components/calendar/CalendarHeader'
import CompactMonth from '../components/calendar/CompactMonth'
import MonthGrid from '../components/calendar/MonthGrid'
import RangeSummary from '../components/calendar/RangeSummary'
import ShowMenu from '../components/calendar/ShowMenu'
import WeekAgenda from '../components/calendar/WeekAgenda'
import WeekColumns from '../components/calendar/WeekColumns'
import DatePicker from '../components/DatePicker'
import EmptyState from '../components/common/EmptyState'
import { iconButtonClass } from '../components/common/formStyles'
import { recordGlyph } from '../components/common/IconColorPicker'
import FilterChipsBar from '../components/filters/FilterChipsBar'
import FilterSheet from '../components/filters/FilterSheet'
import MultiChoiceEditor from '../components/filters/MultiChoiceEditor'
import { FiltersTrigger } from '../components/filters/FiltersTrigger'
import { useCalendar } from '../hooks/useCalendar'
import { useCalendarParams } from '../hooks/useCalendarParams'
import { useCalendarPlannedActions, type CalendarEntryActions } from '../hooks/useCalendarPlannedActions'
import { useBreakpoint, useIsTouch } from '../hooks/useBreakpoint'
import { useHorizontalStepDrag } from '../hooks/useHorizontalStepDrag'
import { useAccounts, useEnabledCurrencies, useMultiCurrency, useWorkspaceCategories } from '../hooks/useDomain'
import { useUpdateWorkspaceSettings } from '../hooks/useWorkspaceSettings'
import { useUserPreferences } from '../contexts/UserPreferencesContext'
import { getApiErrorMessage } from '../utils/errors'
import { createUpdateParams, intListParam } from '../utils/params'
import { currencyLabel } from '../utils/currencies'
import {
  activeFilterCount, buildCalendarFilters, clearAllFilters,
  type CalendarFilterLookups, type CalendarFilterValues, type FilterDef,
} from '../utils/listFilters'
import { rangeFor, shiftDate } from '../utils/calendarGrid'
import { todayIsoDate } from '../utils/dates'
import { formatWeekdayDate } from '../utils/format'
import type { AppliedFilterChip } from '../components/common/AppliedFilters'
import type { CalendarDay, CalendarEntry } from '../types'

/** The /calendar page: view, focused date and visible layers live in the
 *  URL, and the data covers exactly the range the visible view names.
 *  Month renders the whole-month grid from 640px and the compact month
 *  below that. Opening a day at 1024px and up shows its list beside the
 *  grid in a side panel; a phone has the focused day's list under the compact grid on a phone; Week
 *  renders seven day columns from 640px and a day strip above the week's
 *  agenda below that; Day resolves to the focused day's list. Under the
 *  header sits the range's per-currency summary, then the filter row -
 *  applied chips plus an Add-filter menu from 640px (the list pages'
 *  filter idiom), the Filters sheet on a phone, with the Show menu in the
 *  header (640px and up) and inside that sheet on a phone. */
export default function CalendarPage() {
  const { t } = useTranslation('calendar')
  const { t: tCommon } = useTranslation('common')
  const { view, date, layers, setView, setDate, setLayers, openDayView, shift, goToday } = useCalendarParams()
  const { calendarStartDay } = useUserPreferences()
  const { isDesktop, isMobile } = useBreakpoint()
  const isTouch = useIsTouch()
  const { from, to } = rangeFor(view, date, calendarStartDay)

  // The list filters the calendar endpoint mirrors (account, category,
  // currency). Same URL params and read idioms as the Activity lists;
  // never part of the saved view - only the view and the layers are.
  const [searchParams, setSearchParams] = useSearchParams()
  const accountsQuery = useAccounts()
  const categoriesQuery = useWorkspaceCategories()
  const currenciesQuery = useEnabledCurrencies()
  const multiCurrency = useMultiCurrency()
  const accounts = accountsQuery.data ?? []
  const categories = categoriesQuery.data ?? []
  const currencies = currenciesQuery.data ?? []

  const updateParams = createUpdateParams(setSearchParams)
  const accountFilter = intListParam(searchParams, 'account')
  const categoryFilter = intListParam(searchParams, 'category')
  const enabledCodes = new Set(currencies.map((c) => c.code))
  const currencyFilter = (searchParams.get('currency') ?? '')
    .split(',')
    .filter((c) => enabledCodes.has(c))

  const { data, isLoading, isError } = useCalendar({
    from,
    to,
    layers,
    accountId: accountFilter.length > 0 ? accountFilter : undefined,
    categoryId: categoryFilter.length > 0 ? categoryFilter : undefined,
    currencyCode: currencyFilter.length > 0 ? currencyFilter : undefined,
  })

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
  // view shows the day. The panel stays closed until a day is opened, so
  // the cells get the whole width. The tier fork lives inside the handler - a render
  // branch would unmount and remount the grid across the 1024px crossing.
  const [dayPanelOpen, setDayPanelOpen] = useState(false)
  const openDay = (iso: string) => {
    if (isDesktop) {
      setDate(iso)
      setDayPanelOpen(true)
    } else openDayView(iso)
  }

  // Overdue items sit on no visible day of their own: today's list has them.
  const openOverdue = () => {
    if (view === 'month') openDay(todayIsoDate())
    else openDayView(todayIsoDate())
  }
  const overdueCount = data?.overdue?.count ?? 0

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

  // The phone filter sheet opens only through its trigger - never
  // automatically; the trigger's badge count is the visible signal that
  // filters are active. Tier crossing: the sheet is phone-only and the
  // 640+ toolbar row is CSS-gated, so a crossing closes the departing
  // surface (an open sheet surviving an up-crossing would resurrect on
  // rotate-back). Every filter change is already on the URL, so nothing
  // else needs preserving. Loop-safe by construction; StrictMode-idempotent.
  const [sheetOpen, setSheetOpen] = useState(false)
  const [prevMobile, setPrevMobile] = useState(isMobile)
  if (prevMobile !== isMobile) {
    setPrevMobile(isMobile)
    if (!isMobile) setSheetOpen(false)
  }

  // The filter surfaces (640+ toolbar row and phone sheet) over the
  // calendar's three registry defs. Editor option lists mirror the panel
  // fields (the list pages' editor wiring); every category is offered -
  // there is no budget facet here to narrow them by.
  const filterLookups: CalendarFilterLookups = {
    accounts,
    categories,
    multiCurrency,
    selectedCount: (count: number) => tCommon('multiSelect.selectedCount', { count }),
  }
  const filterDefs = buildCalendarFilters(filterLookups)
  const filterValues: CalendarFilterValues = {
    account: accountFilter,
    category: categoryFilter,
    currency: currencyFilter,
  }
  const activeCount = activeFilterCount(filterDefs, filterValues, filterLookups)
  const accountOptions = accounts.map((a) => ({ value: a.id, label: a.name, leading: recordGlyph(a) }))
  const currencyOptions = currencies.map((c) => ({ value: c.code, label: currencyLabel(c.code, c.name) }))
  const categoryOptions = categories.map((c) => ({ value: c.id, label: c.name, leading: recordGlyph(c) }))

  const renderFilterEditor = (def: FilterDef<CalendarFilterValues, CalendarFilterLookups>) => {
    switch (def.id) {
      case 'account':
        return (
          <MultiChoiceEditor
            value={accountFilter}
            onChange={(v) => updateParams({ account: v })}
            options={accountOptions}
            aria-label={t('filters.byAccountAria')}
          />
        )
      case 'category':
        return (
          <MultiChoiceEditor
            value={categoryFilter}
            onChange={(v) => updateParams({ category: v })}
            options={categoryOptions}
            searchable
            aria-label={t('filters.byCategoryAria')}
          />
        )
      case 'currency':
        return (
          <MultiChoiceEditor
            value={currencyFilter}
            onChange={(v) => updateParams({ currency: v })}
            options={currencyOptions}
            aria-label={t('filters.byCurrencyAria')}
          />
        )
    }
  }

  // Applied-filter chips: every active registry filter. Label resolution
  // goes through the calendar-ns t(): the filters section lives in this
  // namespace. Typed i18next only accepts a dynamic key alongside an
  // explicit fallback, so the fallback mirrors the key (every landed
  // labelKey resolves; a missing one would render its own key -
  // immediately visible, never a silent blank).
  const filterLabel = (key: string) => t(key, { defaultValue: key })
  const appliedChips: AppliedFilterChip[] = filterDefs
    .filter((d) => d.isActive(filterValues, filterLookups))
    .map((d) => ({
      id: d.id,
      label: filterLabel(d.labelKey),
      summary: d.summarize(filterValues, filterLookups),
      onRemove: () => updateParams(d.clear()),
    }))

  const clearFilters = () => updateParams(clearAllFilters(filterDefs))

  // Save the current view as this page's defaults: the view and the
  // layers, never the filters or the focused date. The calendar facet is
  // a full replace, so both keys always ride. Toasts are per-call
  // callbacks; the shared hook owns only the cache invalidation.
  const updateSettings = useUpdateWorkspaceSettings()
  const handleSaveDefaults = () => {
    updateSettings.mutate(
      { calendar: { view, layers } },
      {
        onSuccess: () => toast.success(t('saveDefaultsSuccess')),
        onError: (error) => toast.error(getApiErrorMessage(error, t('saveDefaultsFailed'))),
      },
    )
  }

  // The Save view menu's spec, shared verbatim by the 640+ toolbar slot
  // and the phone sheet's saveView prop. The calendar has no bookmarks
  // (the five kinds stand); both menus render the defaults row alone.
  const saveViewSpec = {
    defaults: {
      label: t('saveDefaults'),
      hint: t('saveDefaultsHint'),
      pending: updateSettings.isPending,
      pendingLabel: t('saveDefaultsPending'),
      onSelect: handleSaveDefaults,
    },
    matched: null,
    openedFrom: null,
    actions: { onCreate: () => {}, onEdit: () => {}, onUpdate: () => {} },
  }

  // The phone sheet's footer count: every entry the visible range holds
  // (rendered plus cap-left-out), the layers and filters included.
  // Overdue is a response section - its items sit on no day of the range
  // - so they do not count.
  const rangeEntryCount = (data?.days ?? []).reduce((n, day) => n + day.entries.length + day.more, 0)

  return (
    <div className="p-6 max-sm:p-0 max-w-[90rem] mx-auto">
      <CalendarHeader
        view={view}
        date={date}
        layers={layers}
        onViewChange={setView}
        onToggleLayers={setLayers}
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
      {/* The range's totals in words, main currency first - the summary
          reads the same response as the grids, so its figures already
          respect the visible layers and filters. */}
      <RangeSummary summary={data?.summary ?? {}} />
      {overdueCount > 0 && view !== 'day' && (
        <button
          type="button"
          onClick={openOverdue}
          className="hidden sm:inline-block mb-3 rounded-sm text-xs font-medium text-warning-text underline touch-hit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
        >
          {t('overdueMore', { count: overdueCount })}
        </button>
      )}
      {/* 640+ filter row: applied chips, Add filter, Save view. The
          calendar has no stepper here (the header owns the range) and no
          search or sort members. Hidden below 640, where the sheet is the
          filter surface. */}
      <FilterChipsBar
        filters={filterDefs}
        values={filterValues}
        lookups={filterLookups}
        filterLabel={filterLabel}
        chips={appliedChips}
        onClearAll={clearFilters}
        renderEditor={renderFilterEditor}
        saveView={saveViewSpec}
      />
      {/* Phone filter entry, row-end like the sibling lists. */}
      <div className="sm:hidden mb-3 flex justify-end">
        <FiltersTrigger open={sheetOpen} count={activeCount} onOpen={() => setSheetOpen(true)} />
      </div>
      <FilterSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        filters={filterDefs}
        values={filterValues}
        lookups={filterLookups}
        filterLabel={filterLabel}
        updateParams={updateParams}
        renderEditor={renderFilterEditor}
        show={{ heading: t('showMenu'), rows: <ShowMenu variant="sheet" layers={layers} onToggle={setLayers} /> }}
        saveView={saveViewSpec}
        total={rangeEntryCount}
        footerNoun={t('sheetNoun', { count: rangeEntryCount })}
      />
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
          {dayPanelOpen && (
            <aside className="hidden lg:block lg:w-[300px] shrink-0">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-text">{formatWeekdayDate(date)}</h2>
                <button type="button" onClick={() => setDayPanelOpen(false)} aria-label={t('closeDay')} className={`${iconButtonClass} min-w-8`}>
                  <X size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </div>
              <div {...dayListDrag} className="touch-pan-y">
                {dayList}
              </div>
            </aside>
          )}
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
