// PinnedCategoriesWidget: the budget categories the person follows, up
// to four, one compact row each - name, spent of planned, the budget bar
// with the period's pace tick (BudgetBar's elapsed idiom), and the days
// left in the period. Pins are personal member settings on the home
// facet (pinned_category_ids), managed from this card's settings button
// and from a category's menu on the budget page, so they follow the
// person across devices. Rows render only pins the current period's
// summary can explain, so a deleted category disappears without an
// error; it also stops occupying a pin slot the next time a budget-page
// delete or merge removes it.

import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import toast from 'react-hot-toast'
import { budgetsApi, reportsApi } from '../../api/client'
import { wsKey, wsPlaceholder } from '../../api/queryKeys'
import { useBudgets, useMultiCurrency } from '../../hooks/useDomain'
import { MAX_PINNED_CATEGORIES, useChartSettings, usePinnedCategoryIds } from '../../hooks/useWorkspaceSettings'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import ChartCard, { DataTable, type TableCell } from '../charts/ChartCard'
import BudgetBar from '../budgets/BudgetBar'
import Modal from '../common/Modal'
import Switch from '../common/Switch'
import { bookmarkColorVar } from '../bookmarks/bookmarkMeta'
import { getApiErrorMessage } from '../../utils/errors'
import { displayPeriodName, formatAmount, subtractAmounts } from '../../utils/format'
import { parseAmountNumber } from '../../utils/amountInput'
import { elapsedShare } from '../../utils/budgetPace'
import { todayIsoDate } from '../../utils/dates'
import type { BudgetSummaryItem, Category, Period } from '../../types'

/* Copy of meterFillClass in budgets/BudgetCard.tsx (second consumer; keep
   in sync): exact-cents over check, then the 75% warning split - the
   budget meter's severity rule, never a float compare at the boundary. */
function meterFillClass(actual: string, planned: string): string {
  const diff = subtractAmounts(actual, planned)
  if (!diff.startsWith('-') && diff !== '0.00') return 'bg-negative'
  const plannedNum = parseAmountNumber(planned) ?? 0
  const actualNum = parseAmountNumber(actual) ?? 0
  const pct = plannedNum > 0 ? (actualNum / plannedNum) * 100 : 0
  return pct >= 75 ? 'bg-warning' : 'bg-primary'
}

/** Days remaining in the period after today (local calendar date), 0 on
 *  the last day; null when today sits outside the period - a stale or
 *  future period has no days-left figure. UTC-midnight day numbers, so a
 *  daylight-saving change inside the period cannot shift a day. */
function daysLeftIn(period: Period, today: string): number | null {
  if (today < period.start_date || today > period.end_date) return null
  const utcDay = (isoDate: string) => Date.parse(`${isoDate}T00:00:00Z`) / 86400000
  return utcDay(period.end_date) - utcDay(today)
}

/** The pin-picker modal: one Switch row per active category of the
 *  widget's budget. Toggling saves the whole draft list immediately (the
 *  CustomizeHomeSheet pattern - the facet is a full replace, so every
 *  write carries the complete set) and reverts the row on failure.
 *  Mount-per-use: the caller's conditional render is the open mechanism. */
function PinPicker({ categories, onClose }: {
  categories: Category[]
  onClose: () => void
}) {
  const { t } = useTranslation('dashboard')
  const { pinnedIds, setPinnedIds } = usePinnedCategoryIds()
  const [draft, setDraft] = useState<number[] | null>(null)
  const pins = draft ?? pinnedIds
  const atCap = pins.length >= MAX_PINNED_CATEGORIES

  const toggle = (category: Category) => {
    const next = pins.includes(category.id)
      ? pins.filter((id) => id !== category.id)
      : [...pins, category.id]
    const previous = pins
    setDraft(next)
    setPinnedIds(next).catch((error) => {
      toast.error(getApiErrorMessage(error, t('pinned.pickerSaveFailed')))
      setDraft(previous)
    })
  }

  return (
    // The inner list is the scroll child, never the panel: a panel-level
    // scroll double-scrolls inside the mobile sheet. The desktop body wrapper
    // Modal provides scrolls instead, and the title stays pinned either way.
    <Modal open onClose={onClose} size="sm" className="p-4 flex flex-col" title={t('pinned.pickerTitle')}>
      <p className="text-xs text-text-muted mb-1">{t('pinned.pickerCaption', { count: MAX_PINNED_CATEGORIES })}</p>
      {atCap && <p className="text-xs text-text-muted mb-1">{t('pinned.pickerAtCap')}</p>}
      <div className="divide-y divide-border flex-1 min-h-0 overflow-y-auto overscroll-contain scrollbar-thin pointer-coarse:scrollbar-none">
        {categories.map((category) => {
          const checked = pins.includes(category.id)
          return (
            <div key={category.id} className="flex items-center gap-3 py-2.5 text-sm">
              <span
                className="inline-block h-2 w-2 shrink-0 rounded-full"
                style={{ background: bookmarkColorVar(category.color) }}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate">{category.name}</span>
              <Switch
                checked={checked}
                onChange={() => toggle(category)}
                disabled={!checked && atCap}
                aria-label={checked ? t('pinned.unpinAria', { name: category.name }) : t('pinned.pinAria', { name: category.name })}
              />
            </div>
          )
        })}
      </div>
    </Modal>
  )
}

export default function PinnedCategoriesWidget() {
  const { t } = useTranslation('dashboard')
  const multiCurrency = useMultiCurrency()
  const { workspace } = useWorkspace()
  const { ready: pinsReady, pinnedIds } = usePinnedCategoryIds()
  const { data: budgets = [], isLoading: budgetsLoading } = useBudgets(false)
  // The budget pick rule - default budget first, else the first budget.
  // Third copy of the rule (BudgetWidget, CategoryWidget; keep in sync) -
  // extraction waits for a task whose fence spans those files.
  const budgetId =
    budgets.find((b) => b.id === workspace?.default_budget_id)?.id ?? budgets[0]?.id ?? null
  const budget = budgets.find((b) => b.id === budgetId) ?? null

  // Data-presence gate: `budget?.cadence !== 'custom'` alone is TRUE while
  // budget is undefined and fires a doomed GET on every visit.
  const { data: currentPeriod } = useQuery({
    queryKey: wsKey(workspace?.id, ['current-period', budgetId]),
    queryFn: () => budgetsApi.currentPeriod(budgetId!),
    enabled: budgetId != null && budget != null && budget.cadence !== 'custom',
    retry: false,
  })

  // Same family key as the budget widget and the detail page: every save
  // that refreshes those figures refetches this widget too.
  const { data: summary } = useQuery({
    queryKey: wsKey(workspace?.id, ['budget-summary', budgetId, currentPeriod?.id ?? null]),
    queryFn: () => reportsApi.budgetSummary(budgetId!, currentPeriod!.id),
    enabled: budgetId != null && currentPeriod != null,
    placeholderData: wsPlaceholder(workspace?.id),
  })

  // The budget's active categories: the dot colors and the picker's
  // options. Same family key as the detail page's list, so the manager's
  // move invalidation refetches this query too.
  const { data: categories = [] } = useQuery({
    queryKey: wsKey(workspace?.id, ['categories', budgetId]),
    queryFn: () => budgetsApi.listCategories(budgetId),
    enabled: budgetId != null,
  })

  // First-load pending gates on data presence, not isLoading: the summary
  // stays disabled while its prerequisite resolves, and an isLoading gate
  // would flash the empty branch meanwhile.
  const pending = budgetsLoading || (budgetId != null && summary == null && budget?.cadence !== 'custom')

  // One currency per chart, never converted: the budget's first configured
  // currency that the period's rows carry, else the rows' own first code
  // (the budget widget's pick rule).
  const currency = useMemo(() => {
    const items = summary?.items ?? []
    if (items.length === 0) return null
    const codes = new Set(items.map((i) => i.currency_code))
    return (budget?.currency_codes ?? []).find((c) => codes.has(c)) ?? items[0].currency_code
  }, [summary, budget])

  const colorByCategory = useMemo(
    () => new Map<number, string | null>(categories.map((c): [number, string | null] => [c.id, c.color])),
    [categories],
  )

  // The pinned rows, in pin order (the order the person chose), only the
  // pins this period's summary can explain - a deleted or never-summarized
  // category silently drops out. Same-currency rows only: one currency per
  // chart, never converted.
  const rows = useMemo<BudgetSummaryItem[]>(() => {
    if (summary == null || currency == null) return []
    const byId = new Map(
      summary.items.filter((i) => i.currency_code === currency).map((i) => [i.category_id, i]),
    )
    return pinnedIds.map((id) => byId.get(id)).filter((i) => i != null)
  }, [summary, currency, pinnedIds])

  // Pace tick for the current period; "today" is the local calendar date.
  const paceElapsed = currentPeriod != null ? elapsedShare(currentPeriod) : null
  const daysLeft = currentPeriod != null ? daysLeftIn(currentPeriod, todayIsoDate()) : null

  const tableRows: TableCell[][] = rows.map((i) => [
    i.category_name,
    formatAmount(i.actual),
    formatAmount(i.planned),
    formatAmount(i.remaining),
  ])

  const [pickerOpen, setPickerOpen] = useState(false)
  const pickerAvailable = pinsReady && budgetId != null

  // The card's chart-or-table toggle persists like every other chart's
  // (the pinned list keeps a table view too); the pins picker stays on
  // the plain gear via onOpenSettings - this card hosts no settings menu.
  const chartSettings = useChartSettings('pinned')
  const saveView = (view: 'chart' | 'table') => {
    chartSettings.change({ view }).catch((error) => {
      toast.error(getApiErrorMessage(error, t('chartSettings.saveFailed')))
    })
  }

  return (
    <>
      <ChartCard
        title={t('pinned.title')}
        onOpenSettings={pickerAvailable ? () => setPickerOpen(true) : undefined}
        view={
          chartSettings.ready
            ? { stored: chartSettings.settings.view, onSave: saveView }
            : undefined
        }
        table={<DataTable head={[t('pinned.colCategory'), t('pinned.colSpent'), t('pinned.colPlanned'), t('pinned.colLeft')]} rows={tableRows} />}
      >
        {() => {
          if (pending)
            return (
              <div className="space-y-4">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="space-y-1.5">
                    <div className="h-3 w-2/3 bg-surface-muted rounded-sm animate-pulse" />
                    <div className="h-1 bg-surface-muted rounded-sm animate-pulse" />
                  </div>
                ))}
              </div>
            )
          if (budget == null) return <p className="text-sm text-text-muted py-6 text-center">{t('pinned.noBudget')}</p>
          if (budget.cadence === 'custom' || currentPeriod == null)
            return <p className="text-sm text-text-muted py-6 text-center">{t('pinned.noPeriod')}</p>
          if (pinnedIds.length === 0)
            return (
              <div className="py-6 text-center text-sm text-text-muted">
                <p>{t('pinned.empty')}</p>
                <p className="mt-1">{t('pinned.emptyHint')}</p>
              </div>
            )
          if (rows.length === 0)
            return <p className="text-sm text-text-muted py-6 text-center">{t('pinned.noFigures')}</p>

          return (
            <div>
              <p className="text-[10px] font-mono uppercase tracking-wider text-text-muted mb-2">
                {displayPeriodName(currentPeriod)}
              </p>
              <div className="space-y-3">
                {rows.map((item) => (
                  <div key={item.category_id} className="space-y-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="inline-block h-2 w-2 shrink-0 rounded-full"
                          style={{ background: bookmarkColorVar(colorByCategory.get(item.category_id) ?? null) }}
                          aria-hidden="true"
                        />
                        <span className="text-xs font-medium text-text truncate">{item.category_name}</span>
                      </span>
                      <span className="shrink-0 font-mono text-xs tabular-nums text-text whitespace-nowrap">
                        {t('pinned.spentOf', { spent: formatAmount(item.actual), planned: formatAmount(item.planned) })}
                        {multiCurrency ? ` ${currency}` : ''}
                      </span>
                    </div>
                    {/* Budget bar: the shared bar owns the period tick and
                        the pace word; days left rides its trailing slot. */}
                    <BudgetBar
                      spent={item.actual}
                      planned={item.planned}
                      fillClass={meterFillClass(item.actual, item.planned)}
                      elapsed={paceElapsed}
                      className="mb-1"
                      trailing={daysLeft != null ? t('pinned.daysLeft', { count: daysLeft }) : undefined}
                    />
                  </div>
                ))}
              </div>
            </div>
          )
        }}
      </ChartCard>
      {pickerOpen && <PinPicker categories={categories} onClose={() => setPickerOpen(false)} />}
    </>
  )
}
