import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { addDays, parseISO } from 'date-fns'
import { PieChart } from 'lucide-react'
import { Trans, useTranslation } from 'react-i18next'
import BudgetBar from '../budgets/BudgetBar'
import ChartCard, { DataTable, SERIES_1, type TableCell } from '../charts/ChartCard'
import type { ChartSettingsGroup } from '../charts/ChartSettingsMenu'
import Lines, { type LinePoint, type NeutralLine } from '../charts/Lines'
import { budgetsApi, reportsApi } from '../../api/client'
import { wsKey, wsPlaceholder } from '../../api/queryKeys'
import { useBudgets, useMultiCurrency } from '../../hooks/useDomain'
import { useChartSettings } from '../../hooks/useWorkspaceSettings'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { recordGlyph } from '../common/IconColorPicker'
import { getApiErrorMessage } from '../../utils/errors'
import toast from 'react-hot-toast'
import { displayPeriodName, formatAmount, formatDayMonth, subtractAmounts } from '../../utils/format'
import { parseAmountNumber } from '../../utils/amountInput'
import { sortByCategoryOrder } from '../../utils/categorySelect'
import { elapsedShare, evenPaceAmount } from '../../utils/budgetPace'
import { toIsoDate } from '../../utils/dates'
import type { ChartSettingsChange } from '../../types'

/** Display-only ratio rows: parseAmountNumber, never a raw float coercion
 *  of a persisted Decimal string (money rule). */
function attentionRows(items: { category_id: number; category_name: string; currency_code: string; planned: string; actual: string }[]) {
  const scored = items
    .filter((i) => (parseAmountNumber(i.planned) ?? 0) > 0)
    .map((i) => {
      const planned = parseAmountNumber(i.planned) ?? 0
      const actual = parseAmountNumber(i.actual) ?? 0
      return { item: i, pct: (actual / planned) * 100, over: actual > planned }
    })
  scored.sort((a, b) => (a.over === b.over ? b.pct - a.pct : a.over ? -1 : 1))
  return scored.filter((r) => r.over || r.pct >= 75).slice(0, 3)
}

/* The currency option that clears the stored pick: a string sentinel a
   currency code can never collide with (codes are uppercase letters
   only). Same idiom as the workspace defaults' NO_DEFAULT. */
const NO_CURRENCY = '__default'

/* The built-in comparison: the previous period by the same day. */
const DEFAULT_COMPARE = 'previous' as const

export default function BudgetWidget() {
  const { t } = useTranslation('dashboard')
  const multiCurrency = useMultiCurrency()
  const { workspace } = useWorkspace()
  const { data: budgets = [], isLoading: budgetsLoading } = useBudgets(false)
  const chartSettings = useChartSettings('budget')
  // The pace chart's comparison choice: the built-in compares the
  // previous period by the same day; 'none' turns the comparison line
  // and the compare sentence off.
  const compare = chartSettings.settings.compare ?? DEFAULT_COMPARE
  const budgetId =
    budgets.find((b) => b.id === workspace?.default_budget_id)?.id ?? budgets[0]?.id ?? null
  const budget = budgets.find((b) => b.id === budgetId) ?? null

  const { data: currentPeriod } = useQuery({
    queryKey: wsKey(workspace?.id, ['current-period', budgetId]),
    queryFn: () => budgetsApi.currentPeriod(budgetId!),
    // Data-presence gate: `budget?.cadence !== 'custom'` alone is TRUE while
    // budget is undefined and fires a doomed GET on every visit.
    enabled: budgetId != null && budget != null && budget.cadence !== 'custom',
    retry: false,
  })

  // Same family key as the detail page and the history view, so the periods
  // page's delete invalidations and every save refresh this widget too.
  const { data: summary } = useQuery({
    queryKey: wsKey(workspace?.id, ['budget-summary', budgetId, currentPeriod?.id ?? null]),
    queryFn: () => reportsApi.budgetSummary(budgetId!, currentPeriod!.id),
    enabled: budgetId != null && currentPeriod != null,
    // The workspace check keeps a switch from showing the previous
    // workspace's figures while the new workspace's summary loads.
    placeholderData: wsPlaceholder(workspace?.id),
  })

  // The budget's active categories in display order - the input for the
  // item re-sort below. Same family key as the detail page's list, so the
  // manager's move invalidation refetches this query too.
  const { data: categories = [] } = useQuery({
    queryKey: wsKey(workspace?.id, ['categories', budgetId]),
    queryFn: () => budgetsApi.listCategories(budgetId),
    enabled: budgetId != null,
  })

  // First-load pendings gate on data presence, not isLoading: the summary
  // stays `enabled: false` (no currentPeriod yet) while its prerequisite
  // resolves, and an isLoading gate would flash the empty branch meanwhile.
  const pending = budgetsLoading || (!!budgetId && !summary && budget?.cadence !== 'custom')

  // Summary items arrive name-ordered; re-sort them to the category display
  // order first so same-rank rows (the stable attention sort's ties) surface
  // in the order the pickers and the manager show.
  const attention = useMemo(
    () => attentionRows(sortByCategoryOrder(summary?.items ?? [], categories)),
    [summary, categories],
  )
  const totals = Object.entries(summary?.totals ?? {})

  // A period has a plan only when some category carries a planned amount
  // above zero: the summary also lists categories with spending but no plan,
  // and a row planned at zero is no plan either.
  const hasPlan = summary?.items.some((i) => (parseAmountNumber(i.planned) ?? 0) > 0) ?? false

  // Pace tick for the current period; "today" is the local calendar date.
  const paceElapsed = currentPeriod != null ? elapsedShare(currentPeriod) : null

  // ---- Pace: this period's spending against an even-pace line and,
  // when one exists, the same day of the previous period. ----

  // The pace series rides the budget-summary family: it reads the same
  // actuals as the totals above, so every save that invalidates the
  // summary refetches this chart too ('pace' distinguishes the entry).
  // The compare param rides the key: each comparison choice has its own
  // cache entry, and the param mirrors the query (the derived-query
  // rule).
  const { data: paceData } = useQuery({
    queryKey: wsKey(workspace?.id, ['budget-summary', budgetId, currentPeriod?.id ?? null, 'pace', compare]),
    queryFn: () => reportsApi.periodPace(budgetId!, currentPeriod!.id, compare),
    enabled: budgetId != null && currentPeriod != null,
    placeholderData: wsPlaceholder(workspace?.id),
  })

  // One currency per chart, never converted: the stored pick when the
  // pace data carries it, else the budget's first configured currency
  // when the pace data carries it, else the pace data's own first code.
  const storedCurrency = chartSettings.settings.currency
  const paceCurrency = paceData
    ? (() => {
        const codes = Object.keys(paceData.currencies)
        if (storedCurrency != null && codes.includes(storedCurrency)) return storedCurrency
        return (budget?.currency_codes ?? []).find((c) => c in paceData.currencies) ?? codes[0] ?? null
      })()
    : null
  const pace = paceCurrency != null ? (paceData?.currencies[paceCurrency] ?? null) : null

  // The figures the sentence and the chart share: elapsedDays days of
  // data on an axis of the period's full length. Both read the same
  // arrays at the same day, so they cannot disagree.
  const elapsedDays = pace?.cumulative.length ?? 0
  const periodDays = pace?.days ?? 0
  const paceDayIso =
    paceData != null && elapsedDays > 0
      ? toIsoDate(addDays(parseISO(paceData.period.start_date), elapsedDays - 1))
      : null
  const paceDayLabel = paceDayIso != null ? formatDayMonth(paceDayIso) : null
  const actualToday = pace != null && elapsedDays > 0 ? pace.cumulative[elapsedDays - 1] : null
  const paceToday = pace != null && elapsedDays > 0 ? evenPaceAmount(pace.planned, elapsedDays, periodDays) : null
  const evenDelta = actualToday != null && paceToday != null ? subtractAmounts(actualToday, paceToday) : null

  // A comparison sentence needs the comparison period's name and a
  // same-day figure above zero: against zero there is no percentage.
  // The chart still draws the comparison line; the sentence falls back
  // to even pace.
  const compareData = (() => {
    if (paceData?.comparison_period == null || actualToday == null) return null
    const compareToday = pace?.compare_cumulative?.[elapsedDays - 1] ?? null
    if (compareToday == null || subtractAmounts(compareToday, '0') === '0.00') return null
    const delta = subtractAmounts(actualToday, compareToday)
    // The exact delta picks the variant; the percentage itself is prose
    // rounding (a nonzero delta reads as at least 1%).
    const pct =
      delta === '0.00'
        ? 0
        : Math.max(1, Math.round((Math.abs(parseFloat(actualToday) - parseFloat(compareToday)) / parseFloat(compareToday)) * 100))
    return { name: displayPeriodName(paceData.comparison_period), delta, pct }
  })()

  const paceSentenceNode = (() => {
    if (paceDayLabel == null || evenDelta == null) return null
    if (compareData != null) {
      return compareData.delta === '0.00' ? (
        <Trans
          i18nKey="budget.paceCompareSame"
          t={t}
          values={{ period: compareData.name }}
          components={{ period: <span className="font-mono tabular-nums" /> }}
        />
      ) : (
        <Trans
          i18nKey={compareData.delta.startsWith('-') ? 'budget.paceCompareSlower' : 'budget.paceCompareFaster'}
          t={t}
          values={{ pct: compareData.pct, period: compareData.name }}
          components={{ period: <span className="font-mono tabular-nums" /> }}
        />
      )
    }
    return evenDelta === '0.00' ? (
      <Trans
        i18nKey="budget.paceEvenSame"
        t={t}
        values={{ date: paceDayLabel }}
        components={{ date: <span className="font-mono tabular-nums" /> }}
      />
    ) : (
      <Trans
        i18nKey={evenDelta.startsWith('-') ? 'budget.paceEvenUnder' : 'budget.paceEvenOver'}
        t={t}
        values={{ amount: formatAmount(evenDelta.startsWith('-') ? evenDelta.slice(1) : evenDelta), date: paceDayLabel }}
        components={{ amount: <span className="font-mono tabular-nums" />, date: <span className="font-mono tabular-nums" /> }}
      />
    )
  })()

  // The chart's points: one per day of data. The axis spans the period's
  // full length, so today sits where it belongs in the period and the
  // dashed plan line runs past it to the planned total. Labels are bare
  // day numbers at a weekly stride plus today, minus a weekly one that
  // would touch today's (the period name above carries the month);
  // every point's tooltip and screen-reader label carries the full date.
  const pacePoints: LinePoint[] =
    paceData != null && pace != null
      ? pace.cumulative.map((value, i) => {
          const dayIso = toIsoDate(addDays(parseISO(paceData.period.start_date), i))
          return {
            label: i === elapsedDays - 1 || (i % 7 === 0 && elapsedDays - 1 - i >= 3) ? dayIso.slice(8) : '',
            ariaLabel: formatDayMonth(dayIso),
            value,
          }
        })
      : []
  const paceNeutrals: NeutralLine[] =
    pace != null
      ? [
          {
            key: 'even-pace',
            label: t('budget.paceColPace'),
            values: Array.from({ length: periodDays }, (_, d) => evenPaceAmount(pace.planned, d + 1, periodDays)),
          },
          ...(pace.compare_cumulative != null
            ? [{ key: 'compare', label: t('budget.paceColCompare'), values: pace.compare_cumulative }]
            : []),
        ]
      : []

  // The table view mirrors the chart: one row per day of data, the same
  // figures the lines draw.
  const paceTableHead = [
    t('budget.paceColDay'),
    t('budget.paceColSpent'),
    t('budget.paceColPace'),
    ...(pace?.compare_cumulative != null ? [t('budget.paceColCompare')] : []),
  ]
  const paceTableRows: TableCell[][] =
    paceData != null && pace != null
      ? pace.cumulative.map((value, i) => [
          toIsoDate(addDays(parseISO(paceData.period.start_date), i)).slice(8),
          formatAmount(value),
          formatAmount(evenPaceAmount(pace.planned, i + 1, periodDays)),
          ...(pace.compare_cumulative != null && pace.compare_cumulative[i] !== undefined
            ? [formatAmount(pace.compare_cumulative[i])]
            : []),
        ])
      : []

  // Nothing spent yet: the chart stays out (it would draw only the plan
  // line) and the sentence carries the day on its own.
  const paceHasSpent = pace != null && pace.cumulative.some((v) => (parseAmountNumber(v) ?? 0) > 0)

  // The pace chart's settings groups: comparison and currency (the chart
  // shows one period, so there is no range to pick). Choosing a field's
  // built-in default stores null (no preference); the membership checks
  // re-narrow the menu's loose choice values instead of casting them.
  const saveChange = (change: ChartSettingsChange) => {
    chartSettings.change(change).catch((error) => {
      toast.error(getApiErrorMessage(error, t('chartSettings.saveFailed')))
    })
  }
  const compareGroup: ChartSettingsGroup = {
    key: 'compare',
    label: t('chartSettings.groupCompare'),
    value: compare,
    defaultOption: DEFAULT_COMPARE,
    options: [
      { value: 'previous', label: t('chartSettings.comparePrevious') },
      { value: 'last_year', label: t('chartSettings.compareLastYear') },
      { value: 'none', label: t('chartSettings.compareNone') },
    ],
    changeFor: (value) => ({
      compare: value === 'previous' || value === 'last_year' || value === 'none' ? value : null,
    }),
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

  const paceSection =
    paceSentenceNode == null ? null : (
      <>
        {paceHasSpent && (
          <ChartCard
            title={t('budget.paceTitle')}
            table={<DataTable head={paceTableHead} rows={paceTableRows} />}
            view={
              chartSettings.ready
                ? { stored: chartSettings.settings.view, onSave: (next) => saveChange({ view: next }) }
                : undefined
            }
            settings={
              chartSettings.ready ? { groups: [compareGroup, currencyGroup], onChange: saveChange } : undefined
            }
          >
            {(hidden) => (
              <Lines
                points={pacePoints}
                series={{ key: 'spent', label: t('budget.paceSeriesSpent'), color: SERIES_1 }}
                neutrals={paceNeutrals}
                hidden={hidden}
                loading={false}
                axisSlots={periodDays}
              />
            )}
          </ChartCard>
        )}
        <p className="text-xs text-text-muted">{paceSentenceNode}</p>
      </>
    )

  return (
    <div className="border border-border rounded-sm bg-surface p-4">
      <div className="flex items-center justify-between min-h-8 pointer-coarse:min-h-[44px] mb-3">
        <h3 className="min-w-0 text-sm font-medium text-text flex items-center gap-2">
          {recordGlyph(budget ?? { icon: null, color: null }) ?? <PieChart size={14} strokeWidth={1.5} />}
          {budget ? budget.name : t('budget.title')}
        </h3>
        {budgetId != null && (
          <Link to={`/budgets/${budgetId}/periods`} className="shrink-0 whitespace-nowrap text-xs text-primary hover:text-primary-hover touch-hit">
            {t('budget.historyLink')}
          </Link>
        )}
      </div>
      {pending ? (
        <div className="space-y-3">
          <div className="h-3 w-24 bg-surface-muted rounded-sm animate-pulse" />
          <div className="h-5 w-28 bg-surface-muted rounded-sm animate-pulse" />
          {[0, 1, 2].map((i) => <div key={i} className="h-8 bg-surface-muted rounded-sm animate-pulse" />)}
        </div>
      ) : budget == null ? (
        <div className="text-sm space-y-1">
          <p className="text-text-muted">{t('budget.empty')}</p>
          <Link to="/budgets" className="text-primary hover:text-primary-hover touch-hit">{t('budget.emptyAction')}</Link>
        </div>
      ) : budget.cadence === 'custom' ? (
        <p className="text-sm text-text-muted">{t('budget.customCadence')}</p>
      ) : !hasPlan ? (
        <div className="space-y-3">
          <p className="text-[10px] font-mono uppercase tracking-wider text-text-muted">{currentPeriod && displayPeriodName(currentPeriod)}</p>
          <div className="text-sm space-y-1">
            <p className="text-text-muted">{t('budget.noPlan')}</p>
            <Link to={`/budgets/${budget.id}`} className="text-primary hover:text-primary-hover touch-hit">{t('budget.noPlanAction')}</Link>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-[10px] font-mono uppercase tracking-wider text-text-muted">{currentPeriod && displayPeriodName(currentPeriod)}</p>
          {totals.map(([code, tot]) => {
            // The free-after line earns its row only when the still-unpaid
            // scheduled money drops the figure below the remaining plan -
            // exact cents, never a float compare.
            const freeAfterDiff = subtractAmounts(tot.free_after_scheduled, tot.remaining)
            const freeBelowRemaining = freeAfterDiff.startsWith('-')
            return (
              <div key={code} className="space-y-0.5">
                <p className="font-mono text-sm text-text">
                  {t('budget.spentOf', { spent: formatAmount(tot.actual), planned: formatAmount(tot.planned) })}
                  {multiCurrency ? ` ${code}` : ''}
                </p>
                {freeBelowRemaining && (
                  <p className="font-mono text-xs text-text-muted">
                    {t('budget.freeAfterScheduled', { amount: formatAmount(tot.free_after_scheduled) })}
                    {multiCurrency ? ` ${code}` : ''}
                  </p>
                )}
              </div>
            )
          })}
          {paceSection}
          {/* The attention rows link into the period's date range, so they
              render only when a current period is loaded: a stale budget
              cache during a workspace switch can land here with no period,
              and the rows would otherwise read dates off nothing. */}
          {currentPeriod != null && (
            <>
              <p className="text-[10px] font-mono uppercase tracking-wider text-text-muted">{t('budget.attention')}</p>
              {attention.length === 0 ? (
                <p className="text-sm text-text-muted">{t('budget.allOnTrack')}</p>
              ) : (
                attention.map(({ item, pct, over }) => (
                  <Link
                    key={`${item.category_id}-${item.currency_code}`}
                    to={`/transactions?category=${item.category_id}&from=${currentPeriod!.start_date}&to=${currentPeriod!.end_date}`}
                    className="block rounded-sm hover:bg-surface-hover transition-colors px-1.5 -mx-1.5"
                  >
                    <div className="flex items-baseline justify-between gap-2 mb-1">
                      <span className="min-w-0 text-xs font-medium text-text truncate">{item.category_name}</span>
                      <span className="shrink-0 font-mono text-xs tabular-nums text-text whitespace-nowrap">
                        {formatAmount(item.actual)} <span className="text-[10px] text-text-muted">{t('budget.of')} {formatAmount(item.planned)}</span>
                        {multiCurrency ? ` ${item.currency_code}` : ''}
                      </span>
                    </div>
                    {/* Budget category bar: the shared bar owns the period tick,
                        the pace word and the status row. Severity still lives on
                        the fill this widget passes - over = bg-negative,
                        75%+ = bg-warning. */}
                    <BudgetBar
                      spent={item.actual}
                      planned={item.planned}
                      fillClass={over ? 'bg-negative' : 'bg-warning'}
                      elapsed={paceElapsed}
                      className="mb-1"
                      statusWord={over ? t('budget.statusOver') : t('budget.statusNearLimit')}
                      statusWordClass={over ? 'text-negative-text' : 'text-warning-text'}
                      trailing={`${Math.round(pct)}%`}
                      trailingClass="text-text-muted"
                    />
                  </Link>
                ))
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
