import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { format, parseISO } from 'date-fns'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { getDateLocale } from '../../i18n/dateLocales'
import { useLanguage } from '../../i18n/LanguageContext'
import { formatMonthYear, formatPeriodRange } from '../../utils/format'
import { weekRange } from '../../utils/dates'
import DatePicker from '../DatePicker'
import PageHeader from '../layout/PageHeader'
import SegmentedControl, { type SegmentOption } from '../common/SegmentedControl'
import { controlHeightClass, secondaryButtonClass } from '../common/formStyles'
import { useUserPreferences } from '../../contexts/UserPreferencesContext'
import ShowMenu from './ShowMenu'
import type { CalendarLayerValue, CalendarViewValue } from '../../types'

// Previous/Next chevrons: the shared icon-button register (ring on focus,
// thinnest stroke, enlarged hit area) with the unit named in the label.
const STEP_BUTTON_CLASS =
  'w-8 h-8 flex items-center justify-center rounded-sm text-text-muted hover:bg-surface-hover transition-colors touch-hit ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

// The range label is the date picker's trigger; it keeps the stepper
// label's register (mono caption, wide enough for a week range).
const LABEL_BUTTON_CLASS =
  `font-mono text-xs font-medium text-text min-w-[128px] text-center px-2 rounded-sm hover:bg-surface-hover transition-colors touch-pan-y ${controlHeightClass} ` +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

interface Props {
  view: CalendarViewValue
  /** The focused date, yyyy-MM-dd. */
  date: string
  /** The entry layers currently visible (the Show menu's boxes). */
  layers: CalendarLayerValue[]
  onViewChange: (view: CalendarViewValue) => void
  /** The Show menu's write: the full new layer set after a toggle. */
  onToggleLayers: (layers: CalendarLayerValue[]) => void
  /** Previous/Next: one view-unit back (delta -1) or forward (+1). */
  onShift: (delta: number) => void
  onToday: () => void
  /** A date picked in the calendar popover or sheet. */
  onDatePick: (date: string) => void
}

/** The calendar's header: the page title, the view switch (Month, Week,
 *  Day), the Show menu for the entry layers beside it (both choose what
 *  the view displays and both ride the saved view; phones get Show in the
 *  filter sheet instead, so its trigger display-nones below 640px),
 *  Previous/Next whose names say the unit, Today, and the range label -
 *  "November 2026", the week's "17 Nov - 23 Nov" style range, or the
 *  day's "Tue 18 Nov" - which opens the date picker. The picker rides the
 *  shared DatePicker with its trigger input hidden (the label button IS
 *  the trigger): desktop gets the anchored popover, phones the bottom
 *  sheet, and its Escape consumption lives on this wrapper the same way
 *  DateQuickPick's does. */
export default function CalendarHeader({ view, date, layers, onViewChange, onToggleLayers, onShift, onToday, onDatePick }: Props) {
  const { t } = useTranslation('calendar')
  const { language } = useLanguage()
  const { calendarStartDay } = useUserPreferences()
  const [pickerOpen, setPickerOpen] = useState(false)

  const viewOptions: SegmentOption<CalendarViewValue>[] = [
    { value: 'month', label: t('viewMonth') },
    { value: 'week', label: t('viewWeek') },
    { value: 'day', label: t('viewDay') },
  ]

  // Month and week labels come from the shared formatters (the locale and
  // number style they read apply on their own); the day label pairs an
  // abbreviated weekday with a compact date straight from the date-fns
  // locale - month names never come from a catalog - and gains the year
  // only outside the current one, the same auto-year shape every
  // single-date label in the app uses.
  const locale = getDateLocale(language)
  const week = weekRange(parseISO(date), calendarStartDay)
  const label = view === 'month'
    ? formatMonthYear(date)
    : view === 'week'
      ? formatPeriodRange(week.from, week.to)
      : format(parseISO(date), parseISO(date).getFullYear() === new Date().getFullYear() ? 'EEE d MMM' : 'EEE d MMM y', {
          locale,
        })

  // The names say the unit: "Previous month", not bare chevrons.
  const prevAria = view === 'month' ? t('prevMonth') : view === 'week' ? t('prevWeek') : t('prevDay')
  const nextAria = view === 'month' ? t('nextMonth') : view === 'week' ? t('nextWeek') : t('nextDay')

  return (
    <PageHeader
      title={t('title')}
      actions={
        <div
          className="flex flex-wrap items-center gap-2"
          onKeyDown={(e) => {
            // The hidden DatePicker input cannot own its usual Escape
            // keydown (display:none never focuses), so consume Escape here
            // while the calendar is open - preventDefault plus
            // stopPropagation - or it would bubble into whatever hosts the
            // header and close that instead.
            if (e.key !== 'Escape' || !pickerOpen) return
            e.preventDefault()
            e.stopPropagation()
            setPickerOpen(false)
          }}
        >
          <SegmentedControl value={view} onChange={onViewChange} options={viewOptions} aria-label={t('viewSwitchAria')} />
          {/* The layer Show menu, 640px and up: phones reach it through
              the filter sheet, so the trigger display-nones below sm. */}
          <div className="max-sm:hidden">
            <ShowMenu variant="menu" layers={layers} onToggle={onToggleLayers} />
          </div>
          <div className="flex items-center gap-1" role="group" aria-label={t('navGroupAria')}>
            <button type="button" onClick={() => onShift(-1)} aria-label={prevAria} className={STEP_BUTTON_CLASS}>
              <ChevronLeft size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              aria-label={t('rangeLabelAria')}
              aria-haspopup="dialog"
              aria-expanded={pickerOpen}
              className={LABEL_BUTTON_CLASS}
            >
              {label}
            </button>
            {/* Visually-hidden polite sibling: announces the range while
                the button above keeps a stable accessible name (buttons
                must not be live regions). Exactly one such region lives
                in this component. */}
            <span className="sr-only" aria-live="polite">{label}</span>
            <button type="button" onClick={() => onShift(1)} aria-label={nextAria} className={STEP_BUTTON_CLASS}>
              <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
            <button type="button" onClick={onToday} className={secondaryButtonClass}>
              {t('today')}
            </button>
          </div>
          {/* The calendar half. Its trigger input is visually hidden (the
              range label IS the trigger) but the DatePicker stays mounted
              with its in-flow wrapper: that zero-height wrapper anchors
              the desktop popover and houses the phone sheet. align right
              keeps the popover inside the viewport - the trigger sits at
              the row's end. */}
          <DatePicker
            value={date}
            onChange={onDatePick}
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            align="right"
            className="hidden"
          />
        </div>
      }
    />
  )
}
