import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { addDays, format, parseISO } from 'date-fns'
import { Trans, useTranslation } from 'react-i18next'
import { budgetsApi, reportsApi } from '../../api/client'
import { wsKey, wsPlaceholder } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useEnabledCurrencies } from '../../hooks/useDomain'
import { displayPeriodName, formatAmount, formatMonthYear, subtractAmounts } from '../../utils/format'
import { activeCurrencyCodes } from '../../utils/currencies'
import type { BudgetHistoryPeriod, BudgetSummaryItem } from '../../types'
import ChartCard, { DataTable, SERIES_1, SERIES_2, type ChartSeries, type TableCell } from '../charts/ChartCard'
import Bars from '../charts/Bars'
import Columns, { withMonthGaps } from '../charts/Columns'
import Select from '../common/Select'

/** `valueTone` lets a bad `subTone` color the figure too, for a tile whose
 *  second line only names the currency. */
function StatTile({ label, value, sub, subTone, valueTone = false }: { label: string; value: string; sub?: React.ReactNode; subTone?: 'good' | 'bad' | 'muted'; valueTone?: boolean }) {
  const subClass = subTone === 'good' ? 'text-positive-text' : subTone === 'bad' ? 'text-negative-text' : 'text-text-muted'
  return (
    <div className="border border-border rounded-sm bg-surface p-4">
      <p className="text-[10px] font-mono uppercase tracking-widest text-text-muted mb-1">{label}</p>
      <p className={`font-mono text-base font-semibold tabular-nums ${subTone === 'bad' && valueTone ? 'text-negative-text' : 'text-text'}`}>{value}</p>
      {sub && <p className={`text-xs mt-0.5 ${subClass}`}>{sub}</p>}
    </div>
  )
}

/** Spend meter: fill severity accent → warning → negative; track = lighter step of the fill's own ramp. */
function SpendMeter({ planned, actual }: { planned: number; actual: number }) {
  const { t } = useTranslation('numbers')
  const pct = planned > 0 ? (actual / planned) * 100 : 0
  const fill = pct > 100 ? 'var(--color-negative)' : pct >= 85 ? 'var(--color-warning)' : 'var(--chart-series-1)'
  const label =
    planned <= 0
      ? t('insights.noPlanSet')
      : pct > 100
        ? t('insights.overPlanUsed', { pct: Math.round(pct) })
        : t('insights.planUsed', { pct: Math.round(pct) })
  return (
    <div>
      <div className="h-2 rounded-sm overflow-hidden" style={{ background: 'var(--chart-track)' }}>
        <div className="h-full rounded-r-sm" style={{ width: `${Math.min(pct, 100)}%`, background: fill }} />
      </div>
      <p className="text-[10px] text-text-muted mt-1">{label}</p>
    </div>
  )
}

export default function BudgetInsights({ budgetId }: { budgetId: number }) {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('numbers')
  // The host page owns WHICH budget this view renders (its route param); the
  // ['budget', budgetId] entry is the same one the periods page queries, so
  // the shared cache serves both and archived budgets (absent from the
  // active-budgets list) still resolve here.
  const { data: budget } = useQuery({
    queryKey: wsKey(workspace?.id, ['budget', budgetId]),
    queryFn: () => budgetsApi.get(budgetId),
  })
  const { data: currencies = [] } = useEnabledCurrencies()

  // Materialize + fetch the current period for monthly/N-week budgets.
  const { data: currentPeriod } = useQuery({
    queryKey: wsKey(workspace?.id, ['current-period', budgetId]),
    queryFn: () => budgetsApi.currentPeriod(budgetId!),
    enabled: !!budgetId && budget?.cadence !== 'custom',
    retry: false,
  })

  const historyEnabled = !!budgetId && (budget?.cadence === 'custom' || !!currentPeriod)
  const { data: history, isPlaceholderData } = useQuery({
    queryKey: wsKey(workspace?.id, ['budget-history', budgetId, currentPeriod?.id ?? null]),
    queryFn: () => reportsApi.budgetHistory(budgetId!, 6),
    enabled: historyEnabled,
    placeholderData: wsPlaceholder(workspace?.id),
  })

  const periods = useMemo(() => history?.periods ?? [], [history])
  const currentPeriodId = currentPeriod?.id ?? periods[periods.length - 1]?.id ?? null

  const { data: summary } = useQuery({
    queryKey: wsKey(workspace?.id, ['budget-summary', budgetId, currentPeriodId]),
    queryFn: () => reportsApi.budgetSummary(budgetId!, currentPeriodId!),
    enabled: !!budgetId && !!currentPeriodId,
    placeholderData: wsPlaceholder(workspace?.id),
  })

  // First-load pendings - true from budget selection until the query chain
  // (currentPeriod → history → summary) delivers data. A query waiting on
  // prerequisites (`enabled: false`) also has no data yet, so gating on data
  // presence covers those windows that `isLoading` misses; `placeholderData`
  // keeps budget switches out of this (the opacity-60 dimming handles those).
  const historyPending = !!budgetId && !history
  const summaryPending = !!budgetId && !summary

  // Data presence for the shared derivation: every code the loaded data
  // carries - summary rows and totals plus the six history periods the
  // charts render (a code that only exists in history must stay
  // switchable). Adapted to the util's {currency_code} row shape.
  const dataCurrencies = useMemo(() => {
    const codes = new Set<string>()
    periods.forEach((p) => Object.keys(p.totals).forEach((c) => codes.add(c)))
    ;(summary?.items ?? []).forEach((i) => codes.add(i.currency_code))
    Object.keys(summary?.totals ?? {}).forEach((c) => codes.add(c))
    return Array.from(codes).map((currency_code) => ({ currency_code }))
  }, [periods, summary])

  // Same currency derivation as the budget detail page: the budget's
  // configured currencies in stored order (first = default view),
  // data-only codes appended after in enabled order. The configured set
  // is never empty, so the first code - the default view - is always known.
  const activeCurrencies = useMemo(
    () =>
      activeCurrencyCodes(
        budget?.currency_codes ?? [],
        dataCurrencies,
        currencies.map((c) => c.code),
      ),
    [budget, dataCurrencies, currencies],
  )

  // Derived-until-touched currency selection: the view follows
  // activeCurrencies[0] (the first configured currency) until the user
  // picks a code; a touched code that leaves the list (budget currencies
  // edited, budget switched) falls back to the first entry
  // deterministically. Render-time derivation - no syncing effect.
  const [selectedCurrency, setSelectedCurrency] = useState<string | null>(null)
  const [currencyTouched, setCurrencyTouched] = useState(false)
  const currency = currencyTouched && selectedCurrency !== null && activeCurrencies.includes(selectedCurrency) ? selectedCurrency : activeCurrencies[0]

  // Picking a currency marks the selection touched so re-derivations stop
  // overwriting the user's choice.
  const selectCurrency = (code: string) => {
    setSelectedCurrency(code)
    setCurrencyTouched(true)
  }

  // Mirror of the budget page's band gate: the control renders once the
  // budget and the enabled-currency list are known (chip when exactly one
  // code is active, Select otherwise); while the enabled list is empty
  // the codes are unknowable, so keep today's hide behavior.
  const showCurrencyControl = budget != null && currencies.length > 0

  // The chart kit renders one series pair: slot 1 planned, slot 2 actual -
  // the same keys both charts hide by.
  const seriesLegend: ChartSeries[] = [
    { key: 'planned', label: t('insights.seriesPlanned'), color: SERIES_1 },
    { key: 'actual', label: t('insights.seriesActual'), color: SERIES_2 },
  ]

  // The transactions view scoped to what a mark shows: this budget's
  // transactions (the budget filter), in the chart's currency, within the
  // mark's date window; a category mark narrows to its category.
  const transactionsHref = (params: { categoryId?: number; from: string; to: string }) => {
    const query = new URLSearchParams()
    if (budgetId != null) query.set('budget', String(budgetId))
    if (params.categoryId !== undefined) query.set('category', String(params.categoryId))
    if (currency) query.set('currency', currency)
    query.set('from', params.from)
    query.set('to', params.to)
    return `/transactions?${query.toString()}`
  }
  const periodBounds = summary?.period
  const categoryHref = periodBounds
    ? (item: BudgetSummaryItem) =>
        transactionsHref({ categoryId: item.category_id, from: periodBounds.start_date, to: periodBounds.end_date })
    : undefined
  const periodHref = (period: BudgetHistoryPeriod) => transactionsHref({ from: period.start_date, to: period.end_date })

  const totals = currency ? (summary?.totals[currency] ?? null) : null
  const planned = totals ? parseFloat(totals.planned) : 0
  const actual = totals ? parseFloat(totals.actual) : 0
  const remaining = totals ? parseFloat(totals.remaining) : 0

  // The comparison is with the period that ENDED the day before the current
  // one started, whatever the cadence. That period is looked up by its date,
  // never taken as the entry before the current one in the history list: a
  // transaction dated ahead materializes its month, which then sits after
  // the current period in the list, and a lookup by position would name the
  // current period itself and hide the sentence although the adjacent period
  // is in the list. No period ending on that day (a gap) is no comparison -
  // the difference would be stated against a period that is not the previous
  // one. The history carries whole-period totals and no same-day figure, so
  // the sentence names the whole period.
  const currentStart = summary?.period.start_date ?? currentPeriod?.start_date
  const compareDay = currentStart ? format(addDays(parseISO(currentStart), -1), 'yyyy-MM-dd') : null
  const comparePeriod = compareDay ? (periods.find((p) => p.end_date === compareDay) ?? null) : null
  // No adjacent period is no comparison, and neither is one with neither a
  // plan nor a spend in this currency (it has no entry); the current period
  // without one has spent nothing.
  const compareActual = comparePeriod?.totals[currency]?.actual
  // Exact string math, never parseFloat: the sign of the result picks the
  // sentence, its absolute value is the amount shown, and an equal total is
  // exactly '0.00' (the helper never returns a negative zero).
  const compareDelta = compareActual !== undefined ? subtractAmounts(totals?.actual ?? '0', compareActual) : null
  const compareLess = compareDelta?.startsWith('-') ?? false
  const compareKey = compareDelta === '0.00'
    ? 'insights.compareWholeSame'
    : compareLess
      ? 'insights.compareWholeLess'
      : 'insights.compareWholeMore'
  const compareValues =
    compareDelta !== null && comparePeriod
      ? {
          period: displayPeriodName(comparePeriod),
          amount: formatAmount(compareLess ? compareDelta.slice(1) : compareDelta, currency),
        }
      : null

  // The table lists the chart's columns: a month without a period is a row
  // that says so, where the chart draws the empty slot.
  const { columns } = withMonthGaps(periods, budget?.cadence)
  const periodTableRows: TableCell[][] = currency
    ? columns.map((column) =>
        column.kind === 'gap'
          ? [formatMonthYear(column.month), { text: t('insights.noPeriod'), colSpan: 2 }]
          : [
              displayPeriodName(column.period),
              formatAmount(column.period.totals[currency]?.planned ?? '0'),
              formatAmount(column.period.totals[currency]?.actual ?? '0'),
            ],
      )
    : []
  const categoryTableRows = (summary?.items ?? [])
    .filter((i) => i.currency_code === currency)
    .map((i) => [i.category_name, formatAmount(i.planned), formatAmount(i.actual), formatAmount(i.remaining)])

  return (
    <div className="my-6">
      {/* Filter row - scopes everything below it */}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        {showCurrencyControl &&
          (activeCurrencies.length > 1 ? (
            <div className="w-28">
              <Select
                value={currency}
                onChange={selectCurrency}
                options={activeCurrencies.map((c) => ({ value: c, label: c }))}
                aria-label={t('insights.currencyAriaLabel')}
                mono
                className="w-full"
              />
            </div>
          ) : (
            <span className="inline-flex items-center px-2 py-0.5 border border-border rounded-sm font-mono text-[10px] font-medium uppercase tracking-wider bg-surface text-text select-none">
              {currency}
            </span>
          ))}
        {budget && (
          <Link to={`/budgets/${budget.id}`} className="text-xs text-primary hover:text-primary-hover touch-hit">
            {t('insights.viewBudget')}
          </Link>
        )}
      </div>

      <div className={`space-y-4 transition-opacity ${isPlaceholderData ? 'opacity-60' : ''}`}>
        {/* KPI row - current period */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {summaryPending ? (
            [0, 1, 2].map((i) => (
              <div key={i} className="border border-border rounded-sm bg-surface p-4 space-y-2">
                <div className="h-3 w-24 bg-surface-muted rounded-sm animate-pulse" />
                <div className="h-6 w-28 bg-surface-muted rounded-sm animate-pulse" />
              </div>
            ))
          ) : (
            <>
              <StatTile label={t('insights.plannedPeriodLabel', { period: summary ? displayPeriodName(summary.period) : t('insights.currentPeriodFallback') })} value={totals ? formatAmount(planned) : t('insights.noFigures')} sub={currency ?? undefined} subTone="muted" />
              <StatTile
                label={t('insights.spent')}
                value={totals ? formatAmount(actual) : t('insights.noFigures')}
                sub={
                  compareValues ? (
                    <Trans
                      i18nKey={compareKey}
                      t={t}
                      values={compareValues}
                      components={{
                        period: <span className="font-mono tabular-nums" />,
                        amount: <span className="font-mono tabular-nums" />,
                      }}
                    />
                  ) : (
                    currency
                  )
                }
                subTone="muted"
              />
              <StatTile label={t('insights.remaining')} value={totals ? formatAmount(remaining) : t('insights.noFigures')} sub={currency ?? undefined} subTone={remaining < 0 ? 'bad' : 'muted'} valueTone />
            </>
          )}
        </div>

        <div className="border border-border rounded-sm bg-surface p-4">
          {summaryPending ? <div className="h-8 bg-surface-muted rounded-sm animate-pulse" /> : <SpendMeter planned={planned} actual={actual} />}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ChartCard
            title={t('insights.byCategoryTitle')}
            legend={seriesLegend}
            table={<DataTable head={[t('insights.colCategory'), t('insights.colPlanned'), t('insights.colSpent'), t('insights.colRemaining')]} rows={categoryTableRows} />}
          >
            {(hidden) => (
              <Bars
                items={summary?.items ?? []}
                currency={currency ?? ''}
                loading={summaryPending}
                hidden={hidden}
                hrefFor={categoryHref}
              />
            )}
          </ChartCard>
          <ChartCard
            title={t('insights.byPeriodTitle')}
            legend={seriesLegend}
            table={<DataTable head={[t('insights.colPeriod'), t('insights.colPlanned'), t('insights.colSpent')]} rows={periodTableRows} />}
          >
            {(hidden) => (
              <Columns
                periods={periods}
                currency={currency ?? ''}
                currentPeriodId={currentPeriodId}
                cadence={budget?.cadence}
                loading={historyPending}
                hidden={hidden}
                hrefFor={periodHref}
              />
            )}
          </ChartCard>
        </div>
      </div>
    </div>
  )
}
