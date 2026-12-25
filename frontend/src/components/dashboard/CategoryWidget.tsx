import { useId, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import toast from 'react-hot-toast'
import { budgetsApi, reportsApi, transactionsApi } from '../../api/client'
import { wsKey, wsPlaceholder } from '../../api/queryKeys'
import { useBudgets, useMultiCurrency } from '../../hooks/useDomain'
import { useChartSettings } from '../../hooks/useWorkspaceSettings'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import ChartCard, { DataTable, SERIES_1, type TableCell } from '../charts/ChartCard'
import type { ChartSettingsGroup } from '../charts/ChartSettingsMenu'
import { niceMax } from '../charts/ticks'
import { bookmarkColorVar } from '../bookmarks/bookmarkMeta'
import { getApiErrorMessage } from '../../utils/errors'
import { displayPeriodName, formatAmount, formatQuickPickDate, subtractAmounts, sumAmounts } from '../../utils/format'
import { parseAmountNumber } from '../../utils/amountInput'
import { sortByCategoryOrder } from '../../utils/categorySelect'
import { PAGE_SIZE_OPTIONS } from '../../utils/pageSize'
import type { BudgetSummaryItem, ChartSettingsChange, Period } from '../../types'

/* The widget's chart settings: the metric the bars measure, the row
   order, how many rows show before the rest fold into "Other", and the
   currency. The stored values (null = these built-ins) come from the
   chart settings menu; the drawing paths below are keyed on the resolved
   values. */
type CategoryMetric = 'spent' | 'share' | 'left'
type CategorySort = 'attention' | 'largest' | 'name'
type CategoryTopN = 5 | 8 | 'all'

const DEFAULT_METRIC: CategoryMetric = 'spent'
const DEFAULT_SORT: CategorySort = 'attention'
const DEFAULT_TOP_N: CategoryTopN = 5

/* The currency option that clears the stored pick: a string sentinel a
   currency code can never collide with (codes are uppercase letters
   only). Same idiom as the workspace defaults' NO_DEFAULT. */
const NO_CURRENCY = '__default'

/* The dashed plan marker's color - deliberately not a series token: a plan
   is a reference, not data the bars measure. Same value as Lines.tsx's
   NEUTRAL. */
const PLAN_NEUTRAL = 'var(--color-text-muted)'

// Hoisted so the JSX call site carries no string literal (lint rule: JSX
// expression containers must not hold raw literals; this is a variant
// selector, not UI text).
const SHORT_DATE_VARIANT = 'date' as const

/** How many expenses the drill-down lists. The request takes the smallest
 *  allowlisted page size (anything off the allowlist is rejected with a
 *  422) and this cap is a client-side slice. */
const DRILL_DOWN_COUNT = 3

/** One row the chart draws. The money values stay the exact backend
 *  strings - they are formatted from those, and only the geometry (bar
 *  widths, the scale peak) parses a float. `item` is null on the
 *  aggregated Other row, which has no single category to color or drill
 *  into. */
interface DisplayRow {
  item: BudgetSummaryItem | null
  name: string
  planned: string
  actual: string
  remaining: string
  color: string | null
}

/** The row's figure for the chosen metric, as a display float. */
function metricValue(metric: CategoryMetric, row: DisplayRow): number {
  const planned = parseAmountNumber(row.planned) ?? 0
  const actual = parseAmountNumber(row.actual) ?? 0
  if (metric === 'share') return planned > 0 ? (actual / planned) * 100 : 0
  if (metric === 'left') return parseAmountNumber(row.remaining) ?? 0
  return actual
}

/** Over its plan: exact cents (a float compare could flip a row sitting
 *  exactly on its plan by a fraction of a cent). Spending with no plan is
 *  untracked spending - it counts as over. */
function isOverPlan(row: DisplayRow): boolean {
  const delta = subtractAmounts(row.actual, row.planned)
  return delta !== '0.00' && !delta.startsWith('-')
}

/** Sort weight for "needs attention first": spending with no plan is
 *  unbounded (it floats above every planned row), a planned row weighs by
 *  its share of the plan, and a row with nothing spent weighs zero. The
 *  over/under grouping it feeds is decided exactly in isOverPlan; this is
 *  only the order inside each group. */
function attentionShare(row: DisplayRow): number {
  const planned = parseAmountNumber(row.planned) ?? 0
  const actual = parseAmountNumber(row.actual) ?? 0
  if (actual <= 0) return 0
  if (planned <= 0) return Number.POSITIVE_INFINITY
  return (actual / planned) * 100
}

/** The bar track: the fill on a shared absolute scale, with the plan's
 *  extent as a dashed marker when one sits on this scale. */
function RowBar({ fill, tick }: { fill: number; tick: number | null }) {
  return (
    <div className="border-l border-border pl-px py-0.5 rounded-r-sm">
      <div className="relative h-[7px]">
        <div className="h-full rounded-r-sm" style={{ width: `${fill}%`, background: SERIES_1 }} />
        {tick != null && (
          <span
            className="absolute -top-px -bottom-px w-0 border-l-2 border-dashed"
            style={{ left: `min(calc(${tick}% - 1px), calc(100% - 2px))`, borderColor: PLAN_NEUTRAL }}
            aria-hidden="true"
          />
        )}
      </div>
    </div>
  )
}

/** The row's right-end figures: spent and planned, never a lone number. */
function RowLabel({ row }: { row: DisplayRow }) {
  const { t } = useTranslation('dashboard')
  return (
    <span className="shrink-0 text-[10px] font-mono text-text-muted whitespace-nowrap leading-none">
      {t('category.spentOf', { spent: formatAmount(row.actual), planned: formatAmount(row.planned) })}
    </span>
  )
}

/** A category row: color dot beside the name (the category's own color is
 *  never a bar fill), the metric bar, and the spent-of-planned figures.
 *  Tapping opens the category's drill-down under the chart. */
function CategoryRow({ row, fill, tick, selected, onOpen, currency }: {
  row: DisplayRow
  fill: number
  tick: number | null
  selected: boolean
  onOpen: (row: DisplayRow) => void
  currency: string
}) {
  const { t } = useTranslation('dashboard')
  return (
    <div
      tabIndex={0}
      aria-label={t('category.rowAriaLabel', { name: row.name, spent: formatAmount(row.actual), planned: formatAmount(row.planned), currency })}
      className={`rounded-sm outline-hidden focus-visible:ring-2 focus-visible:ring-border-focus cursor-pointer transition-colors hover:bg-surface-hover px-1.5 py-1 -mx-1.5 ${selected ? 'bg-surface-hover' : ''}`}
      onClick={() => onOpen(row)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen(row)
        }
      }}
    >
      <div className="flex items-center gap-2">
        <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: bookmarkColorVar(row.color) }} aria-hidden="true" />
        <span className="min-w-0 flex-1 text-xs text-text truncate">{row.name}</span>
        <RowLabel row={row} />
      </div>
      <RowBar fill={fill} tick={tick} />
    </div>
  )
}

/** The selected category's drill-down, inside the card: its largest
 *  expenses of this period and the way to all of them. It stays inside the
 *  card on every pointer type - a floating panel cannot be dismissed by a
 *  second tap and blocks the rows under it. */
function CategoryDrilldown({ category, period, multiCurrency }: {
  category: { id: number; name: string; color: string | null }
  period: Period
  multiCurrency: boolean
}) {
  const { t } = useTranslation('dashboard')
  const { workspace } = useWorkspace()
  // Nested under the 'transactions' family: every transaction mutation's
  // invalidation refetches this preview too. The period bounds sit in the
  // key so a different period can never serve this entry.
  const { data, isPending } = useQuery({
    queryKey: wsKey(workspace?.id, ['transactions', 'category-top', category.id, period.start_date, period.end_date]),
    queryFn: () =>
      transactionsApi.getAll({
        category_id: [category.id],
        transaction_type: ['expense'],
        date_from: period.start_date,
        date_to: period.end_date,
        ordering: '-amount',
        page_size: PAGE_SIZE_OPTIONS[0],
      }),
  })
  const top = (data?.items ?? []).slice(0, DRILL_DOWN_COUNT)
  return (
    <div className="mt-3 border-t border-border pt-2 text-xs">
      <div className="flex items-center gap-1.5">
        <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: bookmarkColorVar(category.color) }} aria-hidden="true" />
        <span className="font-medium text-text truncate">{category.name}</span>
        <span className="text-text-muted whitespace-nowrap">{t('category.drillCaption')}</span>
      </div>
      {isPending ? (
        <div className="mt-1.5 space-y-1">
          <div className="h-3 bg-surface-muted rounded-sm animate-pulse" />
          <div className="h-3 w-2/3 bg-surface-muted rounded-sm animate-pulse" />
        </div>
      ) : top.length === 0 ? (
        <p className="mt-1.5 text-text-muted">{t('category.drillEmpty')}</p>
      ) : (
        <ul className="mt-1.5 space-y-1">
          {top.map((tx) => (
            <li key={tx.id} className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate text-text-muted">
                {formatQuickPickDate(tx.date, SHORT_DATE_VARIANT)}
                {tx.description !== '' && ` · ${tx.description}`}
              </span>
              <span className="shrink-0 font-mono tabular-nums text-text whitespace-nowrap">
                {formatAmount(tx.amount)} {multiCurrency ? tx.currency_code : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      <Link
        to={`/transactions?category=${category.id}&from=${period.start_date}&to=${period.end_date}`}
        className="mt-1.5 inline-block text-primary hover:text-primary-hover touch-hit"
      >
        {t('category.showAll')}
      </Link>
    </div>
  )
}

export default function CategoryWidget() {
  const { t } = useTranslation('dashboard')
  const multiCurrency = useMultiCurrency()
  const { workspace } = useWorkspace()
  const { data: budgets = [], isLoading: budgetsLoading } = useBudgets(false)
  const chartSettings = useChartSettings('category')
  // The stored metric, sort and count; null keeps the built-in default
  // each constant carries.
  const metric = chartSettings.settings.metric ?? DEFAULT_METRIC
  const sort = chartSettings.settings.sort ?? DEFAULT_SORT
  const topN = chartSettings.settings.top_n ?? DEFAULT_TOP_N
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
  // that refreshes those figures refetches this chart too.
  const { data: summary } = useQuery({
    queryKey: wsKey(workspace?.id, ['budget-summary', budgetId, currentPeriod?.id ?? null]),
    queryFn: () => reportsApi.budgetSummary(budgetId!, currentPeriod!.id),
    enabled: budgetId != null && currentPeriod != null,
    placeholderData: wsPlaceholder(workspace?.id),
  })

  // The budget's active categories: the dot colors and the display order
  // the sorts fall back on for ties. Same family key as the detail page's
  // list, so the manager's move invalidation refetches this query too.
  const { data: categories = [] } = useQuery({
    queryKey: wsKey(workspace?.id, ['categories', budgetId]),
    queryFn: () => budgetsApi.listCategories(budgetId),
    enabled: budgetId != null,
  })

  // First-load pending gates on data presence, not isLoading: the summary
  // stays disabled while its prerequisite resolves, and an isLoading gate
  // would flash the empty branch meanwhile.
  const pending = budgetsLoading || (budgetId != null && summary == null && budget?.cadence !== 'custom')

  // One currency per chart, never converted: the stored pick when the
  // period's rows carry it, else the budget's first configured currency
  // that the period's rows carry, else the rows' own first code (the
  // budget widget's pick rule).
  const storedCurrency = chartSettings.settings.currency
  const currency = useMemo(() => {
    const items = summary?.items ?? []
    if (items.length === 0) return null
    const codes = new Set(items.map((i) => i.currency_code))
    if (storedCurrency != null && codes.has(storedCurrency)) return storedCurrency
    return (budget?.currency_codes ?? []).find((c) => codes.has(c)) ?? items[0].currency_code
  }, [summary, budget, storedCurrency])

  const colorByCategory = useMemo(
    () => new Map<number, string | null>(categories.map((c): [number, string | null] => [c.id, c.color])),
    [categories],
  )

  // The chart's rows, in category display order first so every sort's
  // ties keep the order the pickers and the manager show (the metric
  // sorts are stable and return 0 on ties).
  const rows = useMemo<DisplayRow[]>(() => {
    const items = (summary?.items ?? []).filter((i) => i.currency_code === currency)
    const ordered = sortByCategoryOrder(items, categories)
    return ordered.map((item) => ({
      item,
      name: item.category_name,
      planned: item.planned,
      actual: item.actual,
      remaining: item.remaining,
      color: colorByCategory.get(item.category_id) ?? null,
    }))
  }, [summary, currency, categories, colorByCategory])

  const sortedRows = useMemo<DisplayRow[]>(() => {
    const decorated = rows.map((row) => ({
      row,
      over: isOverPlan(row),
      share: attentionShare(row),
      value: metricValue(metric, row),
    }))
    if (sort === 'attention') {
      return decorated.sort((a, b) => (a.over === b.over ? b.share - a.share : a.over ? -1 : 1)).map((d) => d.row)
    }
    if (sort === 'largest') {
      return decorated.sort((a, b) => b.value - a.value).map((d) => d.row)
    }
    return decorated.sort((a, b) => a.row.name.localeCompare(b.row.name)).map((d) => d.row)
  }, [rows, metric, sort])

  // Rows past the cap fold into one Other row; opening it reveals the
  // categories it holds, each still a full row with its own drill-down.
  const shown = topN === 'all' ? sortedRows : sortedRows.slice(0, topN)
  const rest = topN === 'all' ? [] : sortedRows.slice(topN)
  const other: DisplayRow | null =
    rest.length > 0
      ? {
          item: null,
          name: t('category.other'),
          planned: sumAmounts(rest.map((r) => r.planned)),
          actual: sumAmounts(rest.map((r) => r.actual)),
          remaining: sumAmounts(rest.map((r) => r.remaining)),
          color: null,
        }
      : null

  // The bars share one absolute scale so magnitudes compare across rows,
  // and only the drawn rows scale the chart. When the metric is raw
  // spending, the plan markers ride the same scale, so a plan can sit
  // past every bar (nobody at their plan yet) without clipping.
  const metricPeak =
    displayRowsPeak(metric, shown, other)
  const planPeak = metric === 'spent' ? displayRowsPlanPeak(shown, other) : 0
  const scaleMax = metric === 'share' ? 100 : niceMax(Math.max(metricPeak, planPeak, 1))
  const fillPct = (row: DisplayRow) => {
    const value = metricValue(metric, row)
    const width = metric === 'share' ? value : (Math.max(value, 0) / scaleMax) * 100
    return Math.min(Math.max(width, 0), 100)
  }
  const planPct = (row: DisplayRow): number | null => {
    if (metric !== 'spent') return null
    const planned = Math.max(parseAmountNumber(row.planned) ?? 0, 0)
    if (planned <= 0) return null
    return Math.min((planned / scaleMax) * 100, 100)
  }

  const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(null)
  const [otherOpen, setOtherOpen] = useState(false)
  const otherRegionId = useId()

  // Tapping a row a second time closes its drill-down; tapping another
  // switches the panel to that category.
  const openCategory = (row: DisplayRow) => {
    const item = row.item
    if (item == null) return
    setSelectedCategoryId((prev) => (prev === item.category_id ? null : item.category_id))
  }

  const selectedRow =
    selectedCategoryId != null
      ? (rows.find((r) => r.item != null && r.item.category_id === selectedCategoryId) ?? null)
      : null

  // The table mirrors the chart and carries every category of the chosen
  // currency - the view where nothing folds into Other.
  const tableRows: TableCell[][] = sortedRows.map((r) => [
    r.name,
    formatAmount(r.actual),
    formatAmount(r.planned),
    formatAmount(r.remaining),
  ])

  // The chart's settings groups: currency and the widget's own metric,
  // sort and count choices. Choosing a field's built-in default stores
  // null (no preference); the membership checks re-narrow the menu's
  // loose choice values instead of casting them.
  const saveChange = (change: ChartSettingsChange) => {
    chartSettings.change(change).catch((error) => {
      toast.error(getApiErrorMessage(error, t('chartSettings.saveFailed')))
    })
  }
  const currencyGroup: ChartSettingsGroup = {
    key: 'currency',
    label: t('chartSettings.groupCurrency'),
    // The stored pick, not the resolved one: with nothing stored the
    // Default row checks, and a stale stored code that matches no option
    // checks no row at all.
    value: storedCurrency ?? NO_CURRENCY,
    defaultOption: NO_CURRENCY,
    options: [
      { value: NO_CURRENCY, label: t('chartSettings.defaultCurrency') },
      ...(budget?.currency_codes ?? []).map((code) => ({ value: code, label: code })),
    ],
    changeFor: (value) => ({ currency: typeof value === 'string' ? value : null }),
  }
  const metricGroup: ChartSettingsGroup = {
    key: 'metric',
    label: t('chartSettings.groupMetric'),
    value: metric,
    defaultOption: DEFAULT_METRIC,
    options: [
      { value: 'spent', label: t('chartSettings.metricSpent') },
      { value: 'share', label: t('chartSettings.metricShare') },
      { value: 'left', label: t('chartSettings.metricLeft') },
    ],
    changeFor: (value) => ({ metric: value === 'spent' || value === 'share' || value === 'left' ? value : null }),
  }
  const sortGroup: ChartSettingsGroup = {
    key: 'sort',
    label: t('chartSettings.groupSort'),
    value: sort,
    defaultOption: DEFAULT_SORT,
    options: [
      { value: 'attention', label: t('chartSettings.sortAttention') },
      { value: 'largest', label: t('chartSettings.sortLargest') },
      { value: 'name', label: t('chartSettings.sortName') },
    ],
    changeFor: (value) => ({ sort: value === 'attention' || value === 'largest' || value === 'name' ? value : null }),
  }
  const topNGroup: ChartSettingsGroup = {
    key: 'top_n',
    label: t('chartSettings.groupCount'),
    value: topN,
    defaultOption: DEFAULT_TOP_N,
    options: [
      { value: 5, label: '5' },
      { value: 8, label: '8' },
      { value: 'all', label: t('chartSettings.topAll') },
    ],
    changeFor: (value) => ({ top_n: value === 5 || value === 8 || value === 'all' ? value : null }),
  }

  return (
    <ChartCard
      title={t('category.title')}
      view={
        chartSettings.ready
          ? { stored: chartSettings.settings.view, onSave: (next) => saveChange({ view: next }) }
          : undefined
      }
      settings={
        chartSettings.ready
          ? { groups: [currencyGroup, metricGroup, sortGroup, topNGroup], onChange: saveChange }
          : undefined
      }
      table={
        <DataTable
          head={[t('category.colCategory'), t('category.colSpent'), t('category.colPlanned'), t('category.colLeft')]}
          rows={tableRows}
        />
      }
    >
      {() => {
        if (pending)
          return (
            <div className="space-y-3">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-4 bg-surface-muted rounded-sm animate-pulse" />
              ))}
            </div>
          )
        if (budget == null) return <p className="text-sm text-text-muted py-6 text-center">{t('category.noBudget')}</p>
        if (budget.cadence === 'custom' || currentPeriod == null)
          return <p className="text-sm text-text-muted py-6 text-center">{t('category.noPeriod')}</p>
        if (rows.length === 0 || metricPeak <= 0)
          return <p className="text-sm text-text-muted py-6 text-center">{t('category.noFigures')}</p>

        return (
          <div>
            <p className="text-[10px] font-mono uppercase tracking-wider text-text-muted mb-2">
              {displayPeriodName(currentPeriod)}
            </p>
            <div className="space-y-2.5">
              {shown.map((row) => (
                <CategoryRow
                  key={row.item != null ? row.item.category_id : row.name}
                  row={row}
                  fill={fillPct(row)}
                  tick={planPct(row)}
                  selected={selectedCategoryId != null && row.item != null && selectedCategoryId === row.item.category_id}
                  onOpen={openCategory}
                  currency={currency ?? ''}
                />
              ))}
              {other != null && (
                <button
                  type="button"
                  aria-expanded={otherOpen}
                  aria-controls={otherRegionId}
                  onClick={() => setOtherOpen((v) => !v)}
                  className="block w-full rounded-sm outline-hidden focus-visible:ring-2 focus-visible:ring-border-focus cursor-pointer transition-colors hover:bg-surface-hover px-1.5 py-1 -mx-1.5 text-left"
                >
                  <div className="flex items-center gap-2">
                    <span className="w-2 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 flex-1 text-xs text-text-muted flex items-center gap-1">
                      <span className="truncate">{t('category.other')}</span>
                      <ChevronDown
                        size={12}
                        strokeWidth={1.5}
                        aria-hidden="true"
                        className={`shrink-0 transition-transform ${otherOpen ? 'rotate-180' : ''}`}
                      />
                    </span>
                    <RowLabel row={other} />
                  </div>
                  <RowBar fill={fillPct(other)} tick={planPct(other)} />
                </button>
              )}
              <div
                id={otherRegionId}
                role="region"
                aria-label={t('category.otherRegion')}
                className={otherOpen ? 'space-y-2.5 mt-2.5' : 'hidden'}
              >
                {rest.map((row) => (
                  <CategoryRow
                    key={row.item != null ? row.item.category_id : row.name}
                    row={row}
                    fill={fillPct(row)}
                    tick={planPct(row)}
                    selected={selectedCategoryId != null && row.item != null && selectedCategoryId === row.item.category_id}
                    onOpen={openCategory}
                    currency={currency ?? ''}
                  />
                ))}
              </div>
            </div>
            {selectedRow != null && selectedRow.item != null && (
              <CategoryDrilldown
                category={{ id: selectedRow.item.category_id, name: selectedRow.name, color: selectedRow.color }}
                period={currentPeriod}
                multiCurrency={multiCurrency}
              />
            )}
          </div>
        )
      }}
    </ChartCard>
  )
}

/** Peak of the metric across the drawn rows (the aggregate included),
 *  clamped at zero per row so an overspent "left" row cannot make the
 *  scale negative. */
function displayRowsPeak(metric: CategoryMetric, shown: DisplayRow[], other: DisplayRow | null): number {
  const drawn = other != null ? [...shown, other] : shown
  if (drawn.length === 0) return 0
  return Math.max(...drawn.map((row) => Math.max(metricValue(metric, row), 0)))
}

/** Peak of the plans across the drawn rows, for the spent metric's
 *  marker scale. */
function displayRowsPlanPeak(shown: DisplayRow[], other: DisplayRow | null): number {
  const drawn = other != null ? [...shown, other] : shown
  if (drawn.length === 0) return 0
  return Math.max(...drawn.map((row) => Math.max(parseAmountNumber(row.planned) ?? 0, 0)))
}
