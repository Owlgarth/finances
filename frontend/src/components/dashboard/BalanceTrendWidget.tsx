import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Trans, useTranslation } from 'react-i18next'
import toast from 'react-hot-toast'
import ChartCard, {
  DataTable,
  SERIES_1,
  SERIES_2,
  type ChartSeries,
  type HiddenSeries,
  type TableCell,
} from '../charts/ChartCard'
import type { ChartSettingsGroup } from '../charts/ChartSettingsMenu'
import Lines, { type LinePoint } from '../charts/Lines'
import { ChartDetails, Tooltip, useChartDetails, useTip, type DetailRow } from '../charts/ChartDetails'
import { axisScale, compact, scaleY } from '../charts/ticks'
import { useAxisLabels } from '../charts/useAxisLabels'
import { reportsApi } from '../../api/client'
import { wsKey, wsPlaceholder } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useChartSettings } from '../../hooks/useWorkspaceSettings'
import { useEnabledCurrencies } from '../../hooks/useDomain'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { getApiErrorMessage } from '../../utils/errors'
import { formatAmount, formatMonthPhrase, formatMonthShort, formatMonthYear, subtractAmounts } from '../../utils/format'
import type { ChartSettingsChange } from '../../types'

/* Chart geometry shared with the kit's line chart (Lines.tsx): plot height
   in px, and the SVG coordinate system - x runs 0..100 so a horizontal
   stretch never distorts stroke widths (non-scaling stroke). */
const PLOT_H = 150
const VIEW_BOX = '0 0 100 150'

/* Months the widget requests when no range is stored. A year of
   month-end points stays readable at phone width; a longer history
   belongs to the reports page. The chart settings menu offers 3, 6 and
   12 around this built-in. */
const MONTHS = 12
const CHART_RANGES = [3, 6, 12] as const

/* The currency option that clears the stored pick: a string sentinel a
   currency code can never collide with (codes are uppercase letters
   only). Same idiom as the workspace defaults' NO_DEFAULT. */
const NO_CURRENCY = '__default'

/* One equal track per month: a track keeps one width whatever its label,
   so a long label wraps instead of widening its column. Mirrors
   pointGrid in Lines.tsx - keep the two in sync. The template literal
   lives outside JSX: inside an attribute it would trip the
   no-literal-string lint. */
function monthGrid(count: number): React.CSSProperties {
  return { gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }
}

// A label carries its year only when its month is not in the current
// one, and only on a chart of more than one month.
function labelNeedsYear(monthEnd: string, monthsCount: number): boolean {
  return monthsCount > 1 && Number(monthEnd.slice(0, 4)) !== new Date().getFullYear()
}

/** One line the chart can draw: the values align index by index with the
 *  response's months and stay the exact backend strings - they are
 *  formatted from those, and only the geometry (scale peak, dot
 *  positions) parses a float. */
interface TrendSeries {
  key: string
  label: string
  values: string[]
}

/** The two-account marks: one line per account in the two series
 *  colors, dots at the month ends, and the whole month's figures as one
 *  screen-reader line. A month opens its figures in the details line
 *  under the chart (touch) or the tooltip (fine pointer). The kit's
 *  Lines draws one series plus neutral references - a second account
 *  line is data, so it rides here with the kit's discipline instead:
 *  series tokens for the lines, ticks.ts for the scale, touch details
 *  inside the card. The legend's hidden set arrives as a prop, so series
 *  visibility is decided in the component body. */
function BalanceTrendChart({ months, series, hidden, loading }: {
  months: string[]
  series: TrendSeries[]
  hidden: HiddenSeries
  loading: boolean
}) {
  const { t } = useTranslation('dashboard')
  const isTouch = useIsTouch()
  const { containerRef, tip, setTip, show } = useTip()
  const { selected, activate, scopeId, marksAttr } = useChartDetails()
  const visible = series.filter((s) => !hidden.has(s.key))
  // The line color rides the series slot, not the account: first line
  // token 1, second line token 2, whatever the accounts are.
  const colors = new Map(series.map((s, i) => [s.key, i === 0 ? SERIES_1 : SERIES_2]))

  // Each point sits in the middle of its month's track, above the label.
  const slotX = (i: number) => ((i + 0.5) / months.length) * 100
  const slotWidthPct = 100 / months.length
  const { labelRef, showsLabel, labelClass } = useAxisLabels(months.length)

  // Both accounts' figures in one screen-reader line.
  const monthAria = (i: number) =>
    t('balanceTrend.monthAriaLabel', {
      month: formatMonthYear(months[i]),
      first: `${series[0].label} ${formatAmount(series[0].values[i])}`,
      second: `${series[1].label} ${formatAmount(series[1].values[i])}`,
    })

  const detailRows = (i: number): DetailRow[] =>
    visible.map((s) => ({ label: s.label, value: formatAmount(s.values[i]), color: colors.get(s.key) ?? SERIES_1 }))
  const showTip = (target: HTMLElement, i: number) => {
    if (isTouch) return
    show(target, formatMonthYear(months[i]), detailRows(i))
  }
  const openMonth = (i: number) =>
    activate({ title: formatMonthYear(months[i]), rows: detailRows(i) })

  if (loading) return <div className="h-44 bg-surface-muted rounded-sm animate-pulse" />

  // Only the visible lines scale the chart. Every visible value at zero:
  // the axis would show fractions with no line to read against it. Negative
  // balances are data like any other and open the axis downwards.
  const visibleValues = visible.flatMap((s) => s.values.map((v) => parseFloat(v)))
  if (months.length === 0 || visible.length === 0 || visibleValues.every((v) => v === 0))
    return <p className="text-sm text-text-muted py-6 text-center">{t('balanceTrend.noFigures')}</p>

  const scale = axisScale(Math.min(...visibleValues), Math.max(...visibleValues))
  const { ticks } = scale
  const y = (value: number) => scaleY(scale, value, PLOT_H)
  const linePoints = (values: string[]) => values.map((v, i) => `${slotX(i)},${y(parseFloat(v))}`).join(' ')

  return (
    <div>
      <div ref={containerRef} {...marksAttr} className="relative">
        {tip && <Tooltip tip={tip} />}
        <div className="flex">
          {/* y ticks */}
          <div className="relative w-10 shrink-0" style={{ height: PLOT_H }}>
            {ticks.map((tick) => (
              <span
                key={tick}
                className="absolute right-1.5 -translate-y-1/2 text-[9px] font-mono tabular-nums text-text-muted"
                style={{ top: y(tick) }}
              >
                {compact(tick)}
              </span>
            ))}
          </div>
          {/* plot */}
          <div className="relative flex-1 border-b border-border" style={{ height: PLOT_H }}>
            {ticks.map((tick) => (
              <div
                key={tick}
                className="absolute left-0 right-0 border-t border-border/60"
                style={{ top: y(tick) }}
              />
            ))}
            {scale.min < 0 && <div className="absolute left-0 right-0 border-t border-text-muted/60" style={{ top: y(0) }} />}
            <svg
              className="absolute inset-0 h-full w-full overflow-visible"
              viewBox={VIEW_BOX}
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              {series.map((s) =>
                hidden.has(s.key) ? null : (
                  <polyline
                    key={s.key}
                    points={linePoints(s.values)}
                    fill="none"
                    stroke={colors.get(s.key)}
                    strokeWidth={1.5}
                    vectorEffect="non-scaling-stroke"
                  />
                ),
              )}
            </svg>
            {/* Dots are HTML, not SVG shapes: the stretch that keeps
                strokes even would draw them as ellipses. */}
            {series.flatMap((s) =>
              hidden.has(s.key)
                ? []
                : s.values.map((v, i) => (
                    <span
                      key={`${s.key}-${i}`}
                      className="absolute h-1.5 w-1.5 rounded-full"
                      style={{ left: `${slotX(i)}%`, top: y(parseFloat(v)), transform: 'translate(-50%, -50%)', background: colors.get(s.key) }}
                    />
                  )),
            )}
            {months.map((_, i) => (
              <div
                key={i}
                tabIndex={0}
                aria-label={monthAria(i)}
                className="absolute top-0 h-full -translate-x-1/2 outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover rounded-sm cursor-pointer"
                style={{ left: `${slotX(i)}%`, width: `${slotWidthPct}%` }}
                onClick={() => openMonth(i)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    openMonth(i)
                  }
                }}
                onPointerMove={(e) => showTip(e.currentTarget, i)}
                onPointerLeave={() => setTip(null)}
                onFocus={(e) => showTip(e.currentTarget, i)}
                onBlur={() => setTip(null)}
              />
            ))}
          </div>
        </div>
        {/* x labels */}
        <div className="flex">
          <div className="w-10 shrink-0" />
          <div ref={labelRef} className="grid flex-1 mt-1" style={monthGrid(months.length)}>
            {months.map((m, i) => (
              <div key={i} className={`min-w-0 text-center text-[10px] font-mono text-text-muted ${labelClass}`}>
                {showsLabel(i) ? formatMonthShort(m, labelNeedsYear(m, months.length)) : null}
              </div>
            ))}
          </div>
        </div>
      </div>
      {selected && <ChartDetails selection={selected} scope={scopeId} />}
    </div>
  )
}

export default function BalanceTrendWidget() {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('dashboard')
  const { data: enabledCurrencies } = useEnabledCurrencies()
  const chartSettings = useChartSettings('balance-trend')
  // The menu's range choices (3/6/12) ride the months param; null keeps
  // the built-in year.
  const monthCount = chartSettings.settings.range ?? MONTHS
  // "Lines per account" draws one line per account of the chosen
  // currency instead of the total; more accounts than the two series
  // colors can name fall back to the table.
  const perAccount = chartSettings.settings.scope === 'accounts'

  // Nested under the 'current-balances' family: the report is the same
  // computed balances the Accounts widget shows, worked back month by
  // month, so every mutation that refreshes those figures refreshes this
  // chart too. The months param rides the key so a range change can
  // never serve the other window's entry.
  const { data } = useQuery({
    queryKey: wsKey(workspace?.id, ['current-balances', 'history', monthCount]),
    queryFn: () => reportsApi.balanceHistory(monthCount),
    placeholderData: wsPlaceholder(workspace?.id),
  })

  // One currency per chart, never converted: the stored pick when the
  // window carries it, else the first shown enabled currency the window
  // carries, else the window's own first code (the budget widget's pick
  // rule).
  const storedCurrency = chartSettings.settings.currency
  const currency = useMemo(() => {
    const codes = Object.keys(data?.totals ?? {})
    if (codes.length === 0) return null
    if (storedCurrency != null && codes.includes(storedCurrency)) return storedCurrency
    return (enabledCurrencies ?? []).find((c) => !c.is_hidden && codes.includes(c.code))?.code ?? codes[0]
  }, [data, enabledCurrencies, storedCurrency])

  const months = data?.months ?? []
  // The chosen currency's total, and its accounts, oldest first. The
  // backend already left out archived accounts and accounts flagged out
  // of the totals, so these series mirror exactly what the Accounts
  // widget counts.
  const total = currency != null ? (data?.totals[currency] ?? []) : []
  const accounts = useMemo(
    () => (data?.accounts ?? []).filter((a) => a.currency_code === currency),
    [data, currency],
  )

  // The lines the chart draws. Total view: one line, the per-currency
  // total. Per-account view: one line per account of the chosen currency;
  // more accounts than the two series colors can name fall back to the
  // table, which carries every account.
  const fallbackToTable = perAccount && accounts.length > 2
  const chartSeries: TrendSeries[] = perAccount
    ? accounts.slice(0, 2).map((a) => ({ key: String(a.id), label: a.name, values: a.balances }))
    : [{ key: 'total', label: t('balanceTrend.seriesTotal'), values: total }]
  const tableSeries = fallbackToTable
    ? accounts.map((a) => ({ key: String(a.id), label: a.name, values: a.balances }))
    : chartSeries

  // The kit's Lines draws a single series; the legend exists only for the
  // per-account pair (a lone toggle has nothing to switch back to).
  const chartLegend: ChartSeries[] | undefined =
    perAccount && chartSeries.length > 1
      ? chartSeries.map((s, i) => ({ key: s.key, label: s.label, color: i === 0 ? SERIES_1 : SERIES_2 }))
      : undefined

  // Per-account mode can hold no accounts at all: before the history
  // query lands (the stored settings blob wins that cold-load race) and
  // permanently in a workspace without reportable ones. There is no
  // first series to draw then, so the single-line consts stay unset
  // instead of picking into an empty list - the card renders the empty
  // sentence and the settings menu stays reachable to switch back.
  const primary = chartSeries[0]
  const lineSeries: ChartSeries | null = primary
    ? { key: primary.key, label: primary.label, color: SERIES_1 }
    : null
  const points: LinePoint[] = primary
    ? months.map((m, i) => ({
        label: formatMonthShort(m, labelNeedsYear(m, months.length)),
        value: primary.values[i],
      }))
    : []

  // The window's change in words: the last month-end against the first,
  // exact cents (a float compare could flip the wording at exact zero).
  // The month is named by the window's first month end. A total view
  // figure only - per-account lines have no single figure to sentence
  // about, so the single-line branch renders it only in the total view.
  const firstMonthLabel = months.length > 0 ? formatMonthPhrase(months[0]) : null
  const delta = total.length > 0 ? subtractAmounts(total[total.length - 1], total[0]) : null
  const changeNode = (() => {
    if (firstMonthLabel == null || delta == null) return null
    if (delta === '0.00') {
      return (
        <Trans
          i18nKey="balanceTrend.changeEven"
          t={t}
          values={{ period: firstMonthLabel }}
          components={{ period: <span className="font-mono tabular-nums" /> }}
        />
      )
    }
    const amount = `${delta.startsWith('-') ? '' : '+'}${formatAmount(delta)}`
    return (
      <Trans
        i18nKey="balanceTrend.changeUp"
        t={t}
        values={{ amount, period: firstMonthLabel }}
        components={{ amount: <span className="font-mono tabular-nums" />, period: <span className="font-mono tabular-nums" /> }}
      />
    )
  })()

  // The table mirrors the chart: one row per month, the same figures the
  // lines draw (every account, in the fallback case the chart cannot).
  const tableHead = [t('balanceTrend.colMonth'), ...tableSeries.map((s) => s.label)]
  const tableRows: TableCell[][] = months.map((m, i) => [
    formatMonthYear(m),
    ...tableSeries.map((s) => formatAmount(s.values[i])),
  ])
  const table = <DataTable head={tableHead} rows={tableRows} />

  // The no-figures gate reads the series the chart draws, not the
  // currency total: in per-account scope two offsetting accounts have a
  // zero total but real peaks. chartSeries is the total line in total
  // scope, so one check over it covers both - the same test
  // BalanceTrendChart runs on its visible series. A history of zeros
  // renders the no-figures sentence in this widget's own words instead of
  // the kit's budget-phrased one.
  const hasFigures = chartSeries.some((s) => s.values.some((v) => parseFloat(v) !== 0))

  // The chart's settings groups: range, currency and the totals /
  // per-account choice. Choosing a field's built-in default stores null
  // (no preference), so the widget keeps following its built-in; the
  // membership checks re-narrow the menu's loose choice values instead
  // of casting them.
  const saveChange = (change: ChartSettingsChange) => {
    chartSettings.change(change).catch((error) => {
      toast.error(getApiErrorMessage(error, t('chartSettings.saveFailed')))
    })
  }
  const rangeGroup: ChartSettingsGroup = {
    key: 'range',
    label: t('chartSettings.groupRange'),
    value: monthCount,
    defaultOption: MONTHS,
    options: CHART_RANGES.map((count) => ({ value: count, label: t('chartSettings.rangeMonths', { count }) })),
    changeFor: (value) => ({ range: value === 3 || value === 6 || value === 12 ? value : null }),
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
      ...(enabledCurrencies ?? []).filter((c) => !c.is_hidden).map((c) => ({ value: c.code, label: c.code })),
    ],
    changeFor: (value) => ({ currency: typeof value === 'string' ? value : null }),
  }
  const scopeGroup: ChartSettingsGroup = {
    key: 'scope',
    label: t('chartSettings.groupLines'),
    value: perAccount ? 'accounts' : 'total',
    defaultOption: 'total',
    options: [
      { value: 'total', label: t('balanceTrend.seriesTotal') },
      { value: 'accounts', label: t('chartSettings.scopeAccounts') },
    ],
    changeFor: (value) => ({ scope: value === 'accounts' ? 'accounts' : value === 'total' ? 'total' : null }),
  }

  return (
    <ChartCard
      title={t('balanceTrend.title')}
      legend={chartLegend}
      table={table}
      view={
        chartSettings.ready
          ? { stored: chartSettings.settings.view, onSave: (next) => saveChange({ view: next }) }
          : undefined
      }
      settings={chartSettings.ready ? { groups: [rangeGroup, currencyGroup, scopeGroup], onChange: saveChange } : undefined}
    >
      {(hidden) => {
        if (data == null) return <div className="h-44 bg-surface-muted rounded-sm animate-pulse" />
        if (lineSeries == null) {
          return <p className="text-sm text-text-muted py-6 text-center">{t('balanceTrend.noFigures')}</p>
        }
        if (fallbackToTable) {
          return (
            <div>
              <p className="text-xs text-text-muted mb-2">{t('balanceTrend.tooManyAccounts')}</p>
              {table}
            </div>
          )
        }
        if (currency == null || !hasFigures) {
          return <p className="text-sm text-text-muted py-6 text-center">{t('balanceTrend.noFigures')}</p>
        }
        if (chartSeries.length === 2) {
          return (
            <BalanceTrendChart months={months} series={chartSeries} hidden={hidden} loading={false} />
          )
        }
        return (
          <div>
            {!perAccount && changeNode != null && <p className="text-xs text-text-muted mb-3">{changeNode}</p>}
            <Lines points={points} series={lineSeries} hidden={hidden} loading={false} />
          </div>
        )
      }}
    </ChartCard>
  )
}
