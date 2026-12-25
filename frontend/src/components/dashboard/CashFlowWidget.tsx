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
import { ChartDetails, Tooltip, useChartDetails, useTip, type DetailRow } from '../charts/ChartDetails'
import { axisScale, compact, scaleY } from '../charts/ticks'
import { useAxisLabels } from '../charts/useAxisLabels'
import { reportsApi } from '../../api/client'
import { wsKey, wsPlaceholder } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useChartSettings } from '../../hooks/useWorkspaceSettings'
import { useEnabledCurrencies, useMultiCurrency } from '../../hooks/useDomain'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { getApiErrorMessage } from '../../utils/errors'
import { formatAmount, formatMonthShort, formatMonthYear, subtractAmounts, sumAmounts } from '../../utils/format'
import { monthRange } from '../../utils/dates'
import type { CashFlowMonth, ChartSettingsChange } from '../../types'

/* Chart geometry shared with the kit's column and line charts (Columns.tsx,
   Lines.tsx): plot height in px, and the SVG coordinate system for the net
   line - x runs 0..100 so a horizontal stretch never distorts stroke widths
   (non-scaling stroke). */
const PLOT_H = 150
const VIEW_BOX = '0 0 100 150'

/* The dashed neutral color of the net reference line - deliberately not a
   series token: a derived line must not read as data. Same value as
   Lines.tsx's NEUTRAL. */
const NEUTRAL = 'var(--color-text-muted)'

/* Months the widget requests when no range is stored. Six paired columns
   stay readable at phone width; a longer history belongs to the reports
   page. The chart settings menu offers 3, 6 and 12 around this
   built-in. */
const MONTHS = 6
const CHART_RANGES = [3, 6, 12] as const

/* The currency option that clears the stored pick: a string sentinel a
   currency code can never collide with (codes are uppercase letters
   only). Same idiom as the workspace defaults' NO_DEFAULT. */
const NO_CURRENCY = '__default'

/* One equal track per month: a track keeps one width whatever its label,
   so a long label wraps instead of widening its column. Mirrors columnGrid
   in Columns.tsx - keep the two in sync. The template literal lives
   outside JSX: inside an attribute it would trip the no-literal-string
   lint. */
function monthGrid(count: number): React.CSSProperties {
  return { gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }
}

/** One month's figures for the chart's chosen currency. The money values
 *  stay the exact backend strings - they are formatted from those, and
 *  only the geometry (heights, scale peak) parses a float. */
interface MonthRow {
  month: string
  income: string
  spending: string
  net: string
}

/** The chart's rows, oldest first. Every month carries the same currency
 *  set (the window's, zero-filled where a month has no records), so a
 *  missing entry reads as zeros rather than absence. */
function monthRows(months: CashFlowMonth[], currency: string): MonthRow[] {
  return months.map((m) => {
    const totals = m.currencies[currency]
    return {
      month: m.month,
      income: totals?.income ?? '0',
      spending: totals?.spending ?? '0',
      net: totals?.net ?? '0',
    }
  })
}

/** The chart marks: paired income/spending columns per month with the net
 *  riding as a dashed neutral line, the month in progress emphasized and
 *  labelled. A month opens its filtered transactions on click (touch: the
 *  details line under the chart). Same structure as Columns.tsx - the
 *  legend's hidden set arrives as a prop, so series visibility is decided
 *  in the component body. */
function CashFlowChart({ rows, currency, legend, summary, hidden, loading, current, isPartial }: {
  rows: MonthRow[]
  currency: string | null
  legend: ChartSeries[]
  summary: React.ReactNode
  hidden: HiddenSeries
  loading: boolean
  current: MonthRow | null
  isPartial: boolean
}) {
  const { t } = useTranslation('dashboard')
  const isTouch = useIsTouch()
  const { containerRef, tip, setTip, show } = useTip()
  const { selected, activate, scopeId, marksAttr } = useChartDetails()
  const showIncome = !hidden.has('income')
  const showSpending = !hidden.has('spending')
  const { labelRef, showsLabel, labelClass } = useAxisLabels(rows.length)

  // A label carries its year only when its month is not in the current
  // one, and only on a chart of more than one month.
  const withYear = (isoMonth: string) => rows.length > 1 && Number(isoMonth.slice(0, 4)) !== new Date().getFullYear()

  // The whole month's figures in one screen-reader line.
  const monthAria = (r: MonthRow) =>
    t('cashflow.monthAriaLabel', {
      month: formatMonthYear(r.month),
      income: formatAmount(r.income),
      spending: formatAmount(r.spending),
      net: formatAmount(r.net),
      currency: currency ?? '',
    })

  // The same /transactions?from=&to= drill-down the budget widget's
  // attention rows use.
  const monthHref = (isoMonth: string) => {
    const range = monthRange(Number(isoMonth.slice(0, 4)), Number(isoMonth.slice(5, 7)) - 1)
    return `/transactions?from=${range.from}&to=${range.to}`
  }

  if (loading) return <div className="h-44 bg-surface-muted rounded-sm animate-pulse" />

  if (rows.length === 0 || currency == null || current == null)
    return <p className="text-sm text-text-muted py-6 text-center">{t('cashflow.noFigures')}</p>

  // Only the visible series scale the chart (a hidden series does not). The
  // net line rides the same scale, and it can fall below zero, so its lowest
  // value opens the axis downwards.
  const netValues = rows.map((r) => parseFloat(r.net))
  const peak = Math.max(
    ...rows.flatMap((r) => [
      ...(showIncome ? [parseFloat(r.income)] : []),
      ...(showSpending ? [parseFloat(r.spending)] : []),
    ]),
    ...netValues,
  )
  const low = Math.min(0, ...netValues)
  if (peak <= 0 && low === 0) return <p className="text-sm text-text-muted py-6 text-center">{t('cashflow.noFigures')}</p>

  const scale = axisScale(low, peak)
  const { ticks } = scale
  const zeroY = scaleY(scale, 0, PLOT_H)
  // A column stands on the zero line: its box keeps the space below zero as
  // padding, and its height is a share of the space above.
  const columnHeight = (value: string) => `${scale.max > 0 ? (parseFloat(value) / scale.max) * 100 : 0}%`
  // Each point sits in the middle of its month's box, above the label.
  const slotX = (i: number) => ((i + 0.5) / rows.length) * 100
  const linePoints = (values: number[]) => values.map((v, i) => `${slotX(i)},${scaleY(scale, v, PLOT_H)}`).join(' ')

  const detailRows = (r: MonthRow): DetailRow[] => [
    ...(showIncome ? [{ label: legend[0].label, value: formatAmount(r.income), color: SERIES_1 }] : []),
    ...(showSpending ? [{ label: legend[1].label, value: formatAmount(r.spending), color: SERIES_2 }] : []),
    { label: t('cashflow.seriesNet'), value: formatAmount(r.net), color: NEUTRAL },
  ]
  const openMonth = (r: MonthRow) =>
    activate({ title: formatMonthYear(r.month), rows: detailRows(r), href: monthHref(r.month) })
  const showTip = (target: HTMLElement, r: MonthRow) => {
    if (isTouch) return
    show(target, formatMonthYear(r.month), detailRows(r))
  }

  return (
    <div>
      {summary}
      <div ref={containerRef} {...marksAttr} className="relative">
        {tip && <Tooltip tip={tip} />}
        <div className="flex">
          {/* y ticks */}
          <div className="relative w-10 shrink-0" style={{ height: PLOT_H }}>
            {ticks.map((tick) => (
              <span
                key={tick}
                className="absolute right-1.5 -translate-y-1/2 text-[9px] font-mono tabular-nums text-text-muted"
                style={{ top: scaleY(scale, tick, PLOT_H) }}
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
                style={{ top: scaleY(scale, tick, PLOT_H) }}
              />
            ))}
            {scale.min < 0 && <div className="absolute left-0 right-0 border-t border-text-muted/60" style={{ top: zeroY }} />}
            {/* One box per month, as wide as its label's box below, so
                every label sits under its own columns. */}
            <div className="absolute inset-0 grid" style={monthGrid(rows.length)}>
              {rows.map((r) => (
                <div
                  key={r.month}
                  tabIndex={0}
                  aria-label={monthAria(r)}
                  className="flex items-end justify-center gap-[2px] h-full min-w-0 outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover transition-colors cursor-pointer"
                  style={{ paddingBottom: PLOT_H - zeroY }}
                  onClick={() => openMonth(r)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      openMonth(r)
                    }
                  }}
                  onPointerMove={(e) => showTip(e.currentTarget, r)}
                  onPointerLeave={() => setTip(null)}
                  onFocus={(e) => showTip(e.currentTarget, r)}
                  onBlur={() => setTip(null)}
                >
                  {showIncome && (
                    <div
                      className="w-[14px] max-w-[38%] rounded-t-sm"
                      style={{ height: columnHeight(r.income), background: SERIES_1 }}
                    />
                  )}
                  {showSpending && (
                    <div
                      className="w-[14px] max-w-[38%] rounded-t-sm"
                      style={{ height: columnHeight(r.spending), background: SERIES_2 }}
                    />
                  )}
                </div>
              ))}
            </div>
            {/* Net rides as a dashed neutral line - a derived value, never
                a third series. */}
            <svg
              className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
              viewBox={VIEW_BOX}
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <polyline
                points={linePoints(netValues)}
                fill="none"
                stroke={NEUTRAL}
                strokeWidth={1.5}
                strokeDasharray="4 3"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          </div>
        </div>
        {/* x labels; the month in progress reads darker than the finished
            ones */}
        <div className="flex">
          <div className="w-10 shrink-0" />
          <div ref={labelRef} className="grid flex-1 mt-1" style={monthGrid(rows.length)}>
            {rows.map((r, i) => (
              <div
                key={r.month}
                className={`min-w-0 text-center text-[10px] font-mono ${labelClass} ${r === current ? 'text-text' : 'text-text-muted'}`}
              >
                {showsLabel(i) ? formatMonthShort(r.month, withYear(r.month)) : null}
              </div>
            ))}
          </div>
        </div>
        {isPartial && (
          <p className="text-[10px] text-text-muted mt-1">
            <Trans
              i18nKey="cashflow.partialCaption"
              t={t}
              values={{ month: formatMonthYear(current.month) }}
              components={{ month: <span className="font-mono tabular-nums" /> }}
            />
          </p>
        )}
      </div>
      {selected && <ChartDetails selection={selected} scope={scopeId} />}
    </div>
  )
}

export default function CashFlowWidget() {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('dashboard')
  const multiCurrency = useMultiCurrency()
  const { data: enabledCurrencies } = useEnabledCurrencies()
  const chartSettings = useChartSettings('cashflow')
  // The menu's range choices (3/6/12) ride the months param; null keeps
  // the built-in half-year.
  const months = chartSettings.settings.range ?? MONTHS

  // Nested under the 'transactions' family: the widget aggregates the same
  // rows the lists show, so every transaction mutation's invalidation
  // refetches it too. No workspace id in the key - the API serves the
  // current workspace. The months param rides the key so a range change
  // can never serve the other window's entry.
  const { data } = useQuery({
    queryKey: wsKey(workspace?.id, ['transactions', 'cashflow', months]),
    queryFn: () => reportsApi.cashFlow(months),
    placeholderData: wsPlaceholder(workspace?.id),
  })

  const legend: ChartSeries[] = [
    { key: 'income', label: t('cashflow.seriesIncome'), color: SERIES_1 },
    { key: 'spending', label: t('cashflow.seriesSpending'), color: SERIES_2 },
  ]

  // One currency per chart, never converted: the stored pick when the
  // window carries it, else the first shown enabled currency the window
  // carries, else the window's own first code (the budget widget's pick
  // rule).
  const storedCurrency = chartSettings.settings.currency
  const currency = useMemo(() => {
    const codes = Object.keys(data?.months[0]?.currencies ?? {})
    if (codes.length === 0) return null
    if (storedCurrency != null && codes.includes(storedCurrency)) return storedCurrency
    return (enabledCurrencies ?? []).find((c) => !c.is_hidden && codes.includes(c.code))?.code ?? codes[0]
  }, [data, enabledCurrencies, storedCurrency])

  const rows = useMemo(
    () => (data != null && currency != null ? monthRows(data.months, currency) : []),
    [data, currency],
  )

  const current = rows.length > 0 ? rows[rows.length - 1] : null
  // The backend marks the month in progress by setting days_counted on its
  // row; an absent flag (an older backend) just skips the label.
  const isPartial = data?.months[data.months.length - 1]?.days_counted != null

  // This month's sentence. The direction claim reads exact cents (a float
  // compare could flip the wording at exact zero); the amount is display
  // formatting only.
  const monthDelta = current != null ? subtractAmounts(current.net, '0') : null

  const monthSentenceNode = (() => {
    if (current == null || monthDelta == null) return null
    if (monthDelta === '0.00') return t('cashflow.summaryEven')
    const saved = !monthDelta.startsWith('-')
    const shown = saved ? current.net : current.net.slice(1)
    const amount = formatAmount(shown)
    return (
      <Trans
        i18nKey={saved ? 'cashflow.summarySaved' : 'cashflow.summarySpentMore'}
        t={t}
        values={{ amount: multiCurrency && currency != null ? `${amount} ${currency}` : amount }}
        components={{ amount: <span className="font-mono tabular-nums" /> }}
      />
    )
  })()

  // Range sentence over the whole window, same exact-cents discipline.
  // Percentage of income is prose rounding (display math): a nonzero delta
  // reads as at least 1%, and against zero income there is no percentage.
  const rangeIncome = sumAmounts(rows.map((r) => r.income))
  const rangeSpending = sumAmounts(rows.map((r) => r.spending))
  const rangeDelta = subtractAmounts(rangeIncome, rangeSpending)
  const hasIncome = subtractAmounts(rangeIncome, '0') !== '0.00'
  const rangePct =
    hasIncome && rangeDelta !== '0.00'
      ? Math.max(1, Math.round((Math.abs(parseFloat(rangeDelta)) / parseFloat(rangeIncome)) * 100))
      : null

  const rangeSentenceNode = (() => {
    if (rows.length === 0 || !hasIncome) return null
    if (rangeDelta === '0.00') return t('cashflow.rangeEven', { count: rows.length })
    const key = rangeDelta.startsWith('-') ? 'cashflow.rangeSpentMore' : 'cashflow.rangeSaved'
    return t(key, { pct: rangePct, count: rows.length })
  })()

  const summaryNode =
    monthSentenceNode == null && rangeSentenceNode == null ? null : (
      <div className="space-y-1 mb-3">
        {monthSentenceNode != null && <div className="text-sm text-text">{monthSentenceNode}</div>}
        {rangeSentenceNode != null && <div className="text-xs text-text-muted">{rangeSentenceNode}</div>}
      </div>
    )

  // The table mirrors the chart: one row per month, the same figures the
  // columns draw. The in-progress month is labelled in its name cell.
  const tableHead = [
    t('cashflow.colMonth'),
    t('cashflow.seriesIncome'),
    t('cashflow.seriesSpending'),
    t('cashflow.seriesNet'),
  ]
  const tableRows: TableCell[][] = rows.map((r) => [
    r === current && isPartial ? `${formatMonthYear(r.month)} (${t('cashflow.partialMarker')})` : formatMonthYear(r.month),
    formatAmount(r.income),
    formatAmount(r.spending),
    formatAmount(r.net),
  ])

  // The chart's settings groups: range and currency. Choosing a field's
  // built-in default stores null (no preference); the membership checks
  // re-narrow the menu's loose choice values instead of casting them.
  const saveChange = (change: ChartSettingsChange) => {
    chartSettings.change(change).catch((error) => {
      toast.error(getApiErrorMessage(error, t('chartSettings.saveFailed')))
    })
  }
  const rangeGroup: ChartSettingsGroup = {
    key: 'range',
    label: t('chartSettings.groupRange'),
    value: months,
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

  return (
    <ChartCard
      title={t('cashflow.title')}
      legend={legend}
      table={<DataTable head={tableHead} rows={tableRows} />}
      view={
        chartSettings.ready
          ? { stored: chartSettings.settings.view, onSave: (next) => saveChange({ view: next }) }
          : undefined
      }
      settings={chartSettings.ready ? { groups: [rangeGroup, currencyGroup], onChange: saveChange } : undefined}
    >
      {(hidden) => (
        <CashFlowChart
          rows={rows}
          currency={currency}
          legend={legend}
          summary={summaryNode}
          hidden={hidden}
          loading={data == null}
          current={current}
          isPartial={isPartial}
        />
      )}
    </ChartCard>
  )
}
