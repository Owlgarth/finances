import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { CalendarDays } from 'lucide-react'
import EmptyState from '../common/EmptyState'
import CalendarAddMenu from './CalendarAddMenu'
import CalendarEntryRow from './CalendarEntryRow'
import { isZeroAmount } from '../../utils/calendarGrid'
import { formatAmount } from '../../utils/format'
import { todayIsoDate } from '../../utils/dates'
import { usePermissions } from '../../hooks/usePermissions'
import type { CalendarEntryActions } from '../../hooks/useCalendarPlannedActions'
import type { CalendarDay, CalendarDayTotals, CalendarEntry, CalendarOverdue } from '../../types'

// A day's per-currency figures in words above the list, actuals first,
// then the pending plans, then the forecast. A figure that is exactly
// zero (exact string test - totals decide their own visibility, never
// arithmetic on parsed floats) is left out, so a day with only spending
// reads "Spent 120.40 PLN" and nothing else.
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

const GROUP_HEADING_CLASS = 'text-[11px] font-medium uppercase tracking-wider text-text-muted mb-1'

interface Props {
  /** The day this list shows, yyyy-MM-dd. */
  date: string
  /** The endpoint's row for that date; undefined while loading. */
  day: CalendarDay | undefined
  /** The overdue section - present only while the visible range contains
   *  today, and every item in it carries an earlier date. */
  overdue: CalendarOverdue | null
  isLoading: boolean
  isError?: boolean
  /** The page's entry actions for the rows' pay/move menus; absent for a
   *  viewer, whose rows are plain record links. */
  actions?: CalendarEntryActions
}

/** One day of the calendar as a list: the day's totals in words above
 *  groups - Overdue (only when the day is today), To pay, Forecast and
 *  Done - with every row opening its record. A writer also gets the day's
 *  add affordance beside the totals: a "+" offering a new transaction and
 *  a new planned item on this date. */
export default function CalendarDayList({ date, day, overdue, isLoading, isError = false, actions }: Props) {
  const { t } = useTranslation('calendar')
  const { canWrite } = usePermissions()
  const isToday = date === todayIsoDate()
  const entries: CalendarEntry[] = day?.entries ?? []

  const overdueItems = isToday ? (overdue?.items ?? []) : []
  // The endpoint reports the exact count but only the first ten entries;
  // the remainder stays visible as a count line instead of vanishing.
  const overdueExtra = isToday && overdue !== null ? overdue.count - overdue.items.length : 0
  const toPay = entries.filter((entry) => entry.kind === 'planned')
  const forecasts = entries.filter((entry) => entry.kind === 'forecast')
  const done = entries.filter((entry) => entry.kind === 'transaction' || entry.kind === 'transfer')
  const more = day?.more ?? 0
  const totals = describeDayTotals(day?.totals ?? {}, t)

  const groups: Array<{ key: string; label: string; items: CalendarEntry[] }> = []
  if (overdueItems.length > 0) groups.push({ key: 'overdue', label: t('groups.overdue'), items: overdueItems })
  if (toPay.length > 0) groups.push({ key: 'toPay', label: t('groups.toPay'), items: toPay })
  if (forecasts.length > 0) groups.push({ key: 'forecast', label: t('groups.forecast'), items: forecasts })
  if (done.length > 0) groups.push({ key: 'done', label: t('groups.done'), items: done })
  const empty = !isLoading && !isError && groups.length === 0 && more === 0

  return (
    <section aria-label={t('dayListAria')}>
      {isError ? (
        <EmptyState message={t('loadFailed')} icon={<CalendarDays size={48} strokeWidth={1.5} className="text-text-muted/30" />} />
      ) : isLoading ? (
        <div className="space-y-2" aria-hidden="true">
          {[0, 1, 2].map((row) => (
            <div key={row} className="h-8 bg-surface-muted rounded-sm animate-pulse" />
          ))}
        </div>
      ) : (
        <>
          {/* The day's add affordance shares a row with the totals; an
              empty day keeps just the "+" - the moment adding is most
              useful. The totals render for every role, the menu
              self-gates to writers, and a viewer's empty day renders
              no stub row. */}
          {(totals.length > 0 || canWrite) && (
            <div className="mb-3 flex items-start justify-between gap-2">
              {totals.length > 0 ? (
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
                  {totals.map((line) => (
                    <p key={line.currency} className="flex flex-wrap items-baseline gap-x-3">
                      {line.parts.map((part) => (
                        <span key={part.label} className="whitespace-nowrap">
                          {part.label} <span className="font-mono text-text">{part.amount}</span>
                        </span>
                      ))}
                      <span className="font-mono text-text">{line.currency}</span>
                    </p>
                  ))}
                </div>
              ) : (
                <span />
              )}
              <CalendarAddMenu date={date} />
            </div>
          )}
          {empty ? (
            <EmptyState message={t('emptyDay')} icon={<CalendarDays size={48} strokeWidth={1.5} className="text-text-muted/30" />} />
          ) : (
            <div className="space-y-4">
              {groups.map((group) => (
                <div key={group.key}>
                  <h3 className={GROUP_HEADING_CLASS}>{group.label}</h3>
                  <div className="flex flex-col gap-1">
                    {group.items.map((entry) => (
                      <CalendarEntryRow key={`${entry.kind}-${entry.id}`} entry={entry} actions={actions} />
                    ))}
                  </div>
                  {group.key === 'overdue' && overdueExtra > 0 && (
                    <p className="mt-1 text-xs text-text-muted">{t('overdueMore', { count: overdueExtra })}</p>
                  )}
                </div>
              ))}
              {more > 0 && <p className="text-xs text-text-muted">{t('moreEntries', { count: more })}</p>}
            </div>
          )}
        </>
      )}
    </section>
  )
}
