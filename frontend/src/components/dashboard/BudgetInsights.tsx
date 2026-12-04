import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { addDays, format, parseISO } from 'date-fns'
import { Table2, ChartColumn } from 'lucide-react'
import { Trans, useTranslation } from 'react-i18next'
import { budgetsApi, reportsApi } from '../../api/client'
import { useEnabledCurrencies } from '../../hooks/useDomain'
import { displayPeriodName, formatAmount, formatMonthShort, formatMonthYear, getNumberStyle, subtractAmounts } from '../../utils/format'
import { monthRange } from '../../utils/dates'
import { activeCurrencyCodes } from '../../utils/currencies'
import Select from '../common/Select'
import type { BudgetHistoryPeriod, BudgetSummaryItem, Cadence } from '../../types'

/* Chart tokens (validated palette, see index.css):
   series-1 = Planned, series-2 = Actual. Text never wears series color. */
const SERIES = {
  planned: 'var(--chart-series-1)',
  actual: 'var(--chart-series-2)',
} as const

/* Legend series in display order; internal keys - the labels resolve
   through t() and the swatch color through SERIES[s]. */
const LEGEND_SERIES = ['planned', 'actual'] as const

/* Compact axis numbers per numberStyle. 'fr-FR' supplies the eu shape:
   NBSP grouping + ',' decimal + neutral Latin compact suffixes (k, M),
   independent of the UI language (number format is its own preference). */
const COMPACT_FMTS: Record<'en' | 'eu', Intl.NumberFormat> = {
  en: new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }),
  eu: new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 }),
}
const compact = (v: string | number) =>
  COMPACT_FMTS[getNumberStyle()].format(typeof v === 'number' ? v : parseFloat(v))

/** Round up to 1/2/5 × 10^k - clean axis maximum. */
function niceMax(max: number): number {
  if (max <= 0) return 1
  const exp = 10 ** Math.floor(Math.log10(max))
  const f = max / exp
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * exp
}

/** Tick step on the same 1/2/5 × 10^k ladder as niceMax's maximum, sized so
 *  a chart gets four or five ticks and every tick lands on a round number. */
function niceStep(max: number): number {
  const exp = 10 ** Math.floor(Math.log10(max))
  const f = max / exp
  return (f <= 1 ? 0.2 : f <= 2 ? 0.5 : f <= 5 ? 1 : 2) * exp
}

interface TipState {
  x: number
  y: number
  title: string
  rows: { series: keyof typeof SERIES; label: string; value: string }[]
}

function Tooltip({ tip }: { tip: TipState }) {
  return (
    <div
      className="absolute z-10 pointer-events-none bg-surface border border-border rounded-sm px-2.5 py-2 text-xs"
      style={{ left: tip.x, top: tip.y, transform: 'translate(-50%, calc(-100% - 6px))' }}
    >
      <p className="text-text-muted mb-1 whitespace-nowrap">{tip.title}</p>
      {tip.rows.map((r) => (
        <p key={r.label} className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="inline-block w-2.5 h-[3px] rounded-full" style={{ background: SERIES[r.series] }} />
          <span className="font-mono font-medium text-text">{r.value}</span>
          <span className="text-text-muted">{r.label}</span>
        </p>
      ))}
    </div>
  )
}

function Legend() {
  const { t } = useTranslation('numbers')
  return (
    <div className="flex items-center gap-3">
      {LEGEND_SERIES.map((s) => (
        <span key={s} className="flex items-center gap-1.5 text-[10px] text-text-muted capitalize">
          <span className="inline-block w-2.5 h-2.5 rounded-[2px]" style={{ background: SERIES[s] }} />
          {s === 'planned' ? t('insights.seriesPlanned') : t('insights.seriesActual')}
        </span>
      ))}
    </div>
  )
}

function StatTile({ label, value, sub, subTone }: { label: string; value: string; sub?: React.ReactNode; subTone?: 'good' | 'bad' | 'muted' }) {
  const subClass = subTone === 'good' ? 'text-positive-text' : subTone === 'bad' ? 'text-negative' : 'text-text-muted'
  return (
    <div className="border border-border rounded-sm bg-surface p-4">
      <p className="text-[10px] font-mono uppercase tracking-widest text-text-muted mb-1">{label}</p>
      <p className="text-xl font-semibold text-text">{value}</p>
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

function useTip() {
  const containerRef = useRef<HTMLDivElement>(null)
  const [tip, setTip] = useState<TipState | null>(null)
  const show = (target: HTMLElement, title: string, rows: TipState['rows']) => {
    const host = containerRef.current
    if (!host) return
    const rect = target.getBoundingClientRect()
    const hostRect = host.getBoundingClientRect()
    setTip({ x: rect.left - hostRect.left + rect.width / 2, y: rect.top - hostRect.top, title, rows })
  }
  return { containerRef, tip, setTip, show }
}

/** Horizontal paired bars: planned vs actual per category (top 6 + Other). */
function CategoryBars({ items, currency, loading }: { items: BudgetSummaryItem[]; currency: string; loading: boolean }) {
  const { t } = useTranslation('numbers')
  const { containerRef, tip, setTip, show } = useTip()

  const rows = useMemo(() => {
    const inCurrency = items.filter((i) => i.currency_code === currency)
    const sorted = [...inCurrency].sort((a, b) => parseFloat(b.planned) - parseFloat(a.planned) || parseFloat(b.actual) - parseFloat(a.actual))
    const top = sorted.slice(0, 6)
    const rest = sorted.slice(6)
    const result = top.map((i) => ({ name: i.category_name, planned: parseFloat(i.planned), actual: parseFloat(i.actual) }))
    if (rest.length > 0) {
      result.push({
        name: t('insights.otherCategory'),
        planned: rest.reduce((s, i) => s + parseFloat(i.planned), 0),
        actual: rest.reduce((s, i) => s + parseFloat(i.actual), 0),
      })
    }
    return result
  }, [items, currency, t])

  if (loading)
    return (
      <div className="space-y-3">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="h-4 bg-surface-muted rounded-sm animate-pulse" />
        ))}
      </div>
    )

  if (rows.length === 0) return <p className="text-sm text-text-muted py-6 text-center">{t('insights.noCategoriesWithData')}</p>

  // Every row at zero: the scale would floor at 1 and draw an axis of
  // fractions with no bar to read against it. The test mirrors niceMax's
  // own floor, so the sentence and the floor cannot disagree.
  const peak = Math.max(...rows.map((r) => Math.max(r.planned, r.actual)))
  if (peak <= 0) return <p className="text-sm text-text-muted py-6 text-center">{t('insights.noFigures')}</p>

  const max = niceMax(peak)

  return (
    <div ref={containerRef} className="relative space-y-2.5">
      {tip && <Tooltip tip={tip} />}
      {rows.map((r) => (
        <div
          key={r.name}
          tabIndex={0}
          aria-label={t('insights.rowAriaLabel', { name: r.name, planned: formatAmount(r.planned), spent: formatAmount(r.actual), currency })}
          className="flex items-center gap-2 group outline-hidden focus-visible:ring-2 focus-visible:ring-border-focus rounded-sm"
          onPointerMove={(e) =>
            show(e.currentTarget, r.name, [
              { series: 'planned', label: t('insights.seriesPlanned'), value: formatAmount(r.planned) },
              { series: 'actual', label: t('insights.seriesSpent'), value: formatAmount(r.actual) },
            ])
          }
          onPointerLeave={() => setTip(null)}
          onFocus={(e) =>
            show(e.currentTarget, r.name, [
              { series: 'planned', label: t('insights.seriesPlanned'), value: formatAmount(r.planned) },
              { series: 'actual', label: t('insights.seriesSpent'), value: formatAmount(r.actual) },
            ])
          }
          onBlur={() => setTip(null)}
        >
          <span className="w-24 shrink-0 text-xs text-text truncate">{r.name}</span>
          <div className="flex-1 border-l border-border pl-px py-0.5 group-hover:bg-surface-hover rounded-r-sm transition-colors">
            <div className="h-[7px] rounded-r-sm" style={{ width: `${(r.planned / max) * 100}%`, background: SERIES.planned }} />
            <div className="h-[2px]" />
            <div className="flex items-center gap-1.5">
              <div className="h-[7px] rounded-r-sm" style={{ width: `${(r.actual / max) * 100}%`, background: SERIES.actual }} />
              <span className="text-[10px] font-mono text-text-muted leading-none">{compact(r.actual)}</span>
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

/* The chart keeps the newest eight columns: more would make a phone's
   column narrower than a bar pair. */
const COLUMN_CAP = 8

/** One chart column: a period, or a calendar month a monthly budget has no
 *  period for. `month` is the month's first day as an ISO date. */
type HistoryColumn =
  | { kind: 'period'; period: BudgetHistoryPeriod }
  | { kind: 'gap'; month: string }

/** The first day of the calendar month an ISO date falls in. Slicing the
 *  string is exact: the date is already yyyy-MM-dd and no time zone is
 *  involved. */
function monthStart(isoDate: string): string {
  return `${isoDate.slice(0, 7)}-01`
}

/** The ISO date a column's axis label names: the period's start, or the
 *  missing month itself. */
function columnDate(column: HistoryColumn): string {
  return column.kind === 'gap' ? column.month : column.period.start_date
}

/** As many equal tracks as columns: a track keeps one width whatever its
 *  content, so a long label wraps instead of widening its column. The
 *  template literal lives outside JSX: inside an attribute it would trip
 *  the no-literal-string lint. */
function columnGrid(count: number): React.CSSProperties {
  return { gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }
}

/**
 * The chart's columns for a budget's history, oldest first.
 *
 * The history endpoint answers with the periods that EXIST, oldest first.
 * Drawn as they are, a monthly budget with no period for a month between
 * two existing ones shows its neighbours side by side and reads as
 * continuity. So for a monthly budget the columns are the calendar months
 * from the oldest period's start month to the newest period's: a month
 * carries the periods starting in it (list order), or one gap entry when
 * none starts in it. Weeks and custom cadences have no calendar month that
 * could be missing, so their periods are the columns as they are. An
 * unknown cadence takes that same branch: a gap is a claim about the data,
 * made only for a budget known to be monthly.
 *
 * At most COLUMN_CAP columns are kept, the newest ones. newestHiddenMonth
 * is the month of the newest column that was cut (the caption names it),
 * or null when nothing was cut.
 *
 * Worked examples (docblock examples are the contract - the frontend has
 * no test runner, so they are the review reference; keep them in sync if
 * the behavior ever changes):
 *   monthly, one month missing, nothing cut:
 *     withMonthGaps([Aug 2026, Sep 2026, Nov 2026], 'monthly')
 *       === { columns: [period Aug, period Sep, gap '2026-10-01', period Nov], newestHiddenMonth: null }
 *   monthly, across a year boundary:
 *     withMonthGaps([Nov 2026, Feb 2027], 'monthly').columns
 *       === [period Nov, gap '2026-12-01', gap '2027-01-01', period Feb]
 *   monthly, six periods over ten months (Feb, May, Jul, Aug, Oct, Nov 2026):
 *     the two oldest columns are cut and newestHiddenMonth === '2026-03-01'
 *   weekly and custom cadence: the periods as they are, newestHiddenMonth null
 *   no periods: { columns: [], newestHiddenMonth: null }
 */
function withMonthGaps(
  periods: BudgetHistoryPeriod[],
  cadence: Cadence | undefined,
): { columns: HistoryColumn[]; newestHiddenMonth: string | null } {
  if (periods.length === 0) return { columns: [], newestHiddenMonth: null }

  let all: HistoryColumn[]
  if (cadence !== 'monthly') {
    all = periods.map((period) => ({ kind: 'period', period }))
  } else {
    // The periods starting in each month (yyyy-MM), in list order.
    const byMonth = new Map<string, BudgetHistoryPeriod[]>()
    for (const period of periods) {
      const key = period.start_date.slice(0, 7)
      const starting = byMonth.get(key)
      if (starting) {
        starting.push(period)
      } else {
        byMonth.set(key, [period])
      }
    }
    // Months counted from year zero, so one difference spans a year end.
    const monthIndex = (isoDate: string) => Number(isoDate.slice(0, 4)) * 12 + Number(isoDate.slice(5, 7)) - 1
    const first = monthIndex(periods[0].start_date)
    const last = monthIndex(periods[periods.length - 1].start_date)
    all = []
    for (let index = first; index <= last; index++) {
      const month = monthRange(Math.floor(index / 12), index % 12).from
      const starting = byMonth.get(month.slice(0, 7)) ?? []
      if (starting.length === 0) {
        all.push({ kind: 'gap', month })
      } else {
        for (const period of starting) all.push({ kind: 'period', period })
      }
    }
  }

  const cut = Math.max(0, all.length - COLUMN_CAP)
  const firstHidden = cut > 0 ? all[cut - 1] : null
  return {
    columns: cut > 0 ? all.slice(cut) : all,
    newestHiddenMonth: firstHidden === null ? null : monthStart(columnDate(firstHidden)),
  }
}

/** Grouped columns: planned vs actual per period, oldest first. A monthly
 *  budget's months without a period keep an empty, labeled column. */
function PeriodColumns({ periods, currency, currentPeriodId, cadence, loading }: { periods: BudgetHistoryPeriod[]; currency: string; currentPeriodId: number | null; cadence: Cadence | undefined; loading: boolean }) {
  const { t } = useTranslation('numbers')
  const { containerRef, tip, setTip, show } = useTip()

  const { columns, newestHiddenMonth } = withMonthGaps(periods, cadence)
  const hasGap = columns.some((column) => column.kind === 'gap')
  // A label carries its year only when its column is not in the current
  // one, and only on a chart of more than one column.
  const withYear = (column: HistoryColumn) => columns.length > 1 && Number(columnDate(column).slice(0, 4)) !== new Date().getFullYear()
  // A gap has no figures: it adds nothing to the scale.
  const figures = (column: HistoryColumn) =>
    column.kind === 'gap'
      ? { planned: 0, actual: 0 }
      : {
          planned: parseFloat(column.period.totals[currency]?.planned ?? '0'),
          actual: parseFloat(column.period.totals[currency]?.actual ?? '0'),
        }

  if (loading) return <div className="h-44 bg-surface-muted rounded-sm animate-pulse" />

  if (columns.length === 0) return <p className="text-sm text-text-muted py-6 text-center">{t('insights.noPeriodsYet')}</p>

  // Every column at zero (a gap carries nothing): the floored scale would
  // draw an axis of fractions with no bar to read against it.
  const peak = Math.max(...columns.map((column) => Math.max(figures(column).planned, figures(column).actual)))
  if (peak <= 0) return <p className="text-sm text-text-muted py-6 text-center">{t('insights.noFigures')}</p>

  const max = niceMax(Math.max(peak, 1))
  // Quarters of a round maximum are not round (1250, 3750 on a 5K axis); the
  // step rides the same ladder as the maximum, so every tick is round.
  const step = niceStep(max)
  const ticks = Array.from({ length: Math.round(max / step) }, (_, i) => (i + 1) * step)
  const PLOT_H = 150

  return (
    <div ref={containerRef} className="relative">
      {tip && <Tooltip tip={tip} />}
      <div className="flex">
        {/* y ticks */}
        <div className="relative w-10 shrink-0" style={{ height: PLOT_H }}>
          {ticks.map((tick) => (
            <span key={tick} className="absolute right-1.5 -translate-y-1/2 text-[9px] font-mono tabular-nums text-text-muted" style={{ top: PLOT_H - (tick / max) * PLOT_H }}>
              {compact(tick)}
            </span>
          ))}
        </div>
        {/* plot */}
        <div className="relative flex-1 border-b border-border" style={{ height: PLOT_H }}>
          {ticks.map((tick) => (
            <div key={tick} className="absolute left-0 right-0 border-t border-border/60" style={{ top: PLOT_H - (tick / max) * PLOT_H }} />
          ))}
          {/* One box per column, as wide as its label's box below, so every
              label sits under its own bars. */}
          <div className="absolute inset-0 grid" style={columnGrid(columns.length)}>
            {columns.map((column) => {
              if (column.kind === 'gap') {
                // Hollow on purpose: a period with no plan and no spend also
                // draws no bars, so a blank column would not say "no period".
                // Not a tab stop: the name is read without a focus target.
                return (
                  <div
                    key={column.month}
                    role="img"
                    aria-label={t('insights.noPeriodAria', { month: formatMonthYear(column.month) })}
                    className="w-[30px] justify-self-center border border-text-muted"
                    style={{ height: PLOT_H }}
                  />
                )
              }
              const { period } = column
              const { planned, actual } = figures(column)
              return (
                <div
                  key={period.id}
                  tabIndex={0}
                  aria-label={t('insights.rowAriaLabel', { name: displayPeriodName(period), planned: formatAmount(planned), spent: formatAmount(actual), currency })}
                  className="flex items-end justify-center gap-[2px] h-full outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover transition-colors"
                  onPointerMove={(e) =>
                    show(e.currentTarget, displayPeriodName(period), [
                      { series: 'planned', label: t('insights.seriesPlanned'), value: formatAmount(planned) },
                      { series: 'actual', label: t('insights.seriesSpent'), value: formatAmount(actual) },
                    ])
                  }
                  onPointerLeave={() => setTip(null)}
                  onFocus={(e) =>
                    show(e.currentTarget, displayPeriodName(period), [
                      { series: 'planned', label: t('insights.seriesPlanned'), value: formatAmount(planned) },
                      { series: 'actual', label: t('insights.seriesSpent'), value: formatAmount(actual) },
                    ])
                  }
                  onBlur={() => setTip(null)}
                >
                  <div className="w-[14px] rounded-t-sm" style={{ height: `${(planned / max) * 100}%`, background: SERIES.planned }} />
                  <div className="w-[14px] rounded-t-sm" style={{ height: `${(actual / max) * 100}%`, background: SERIES.actual }} />
                </div>
              )
            })}
          </div>
        </div>
      </div>
      {/* x labels */}
      <div className="flex">
        <div className="w-10 shrink-0" />
        <div className="grid flex-1 mt-1" style={columnGrid(columns.length)}>
          {columns.map((column) => (
            <div
              key={column.kind === 'gap' ? column.month : column.period.id}
              className={`min-w-0 text-center text-[10px] font-mono whitespace-normal break-words ${column.kind === 'period' && column.period.id === currentPeriodId ? 'text-text' : 'text-text-muted'}`}
            >
              {formatMonthShort(columnDate(column), withYear(column))}
            </div>
          ))}
        </div>
      </div>
      {/* Said only while something needs saying: the newest month cut from
          the chart first, then what an empty slot means. */}
      {(newestHiddenMonth !== null || hasGap) && (
        <p className="text-[10px] text-text-muted mt-1">
          {newestHiddenMonth !== null && (
            <>
              <Trans
                i18nKey="insights.earlierHidden"
                t={t}
                values={{ month: formatMonthYear(newestHiddenMonth) }}
                components={{ month: <span className="font-mono tabular-nums" /> }}
              />{' '}
            </>
          )}
          {hasGap && <Trans i18nKey="insights.gapCaption" t={t} />}
        </p>
      )}
    </div>
  )
}

/** A label that fills the rest of its row in the muted tone, in place of
 *  the row's value cells: a month without a period has no figures. */
interface SpanningLabel {
  text: string
  colSpan: number
}

type TableCell = string | number | SpanningLabel

function DataTable({ head, rows }: { head: string[]; rows: TableCell[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-[9px] font-mono uppercase tracking-widest text-text-muted border-b border-border">
            {head.map((h, i) => (
              <th key={h} className={`py-1.5 px-2 ${i === 0 ? 'text-left' : 'text-right'}`}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((cell, ci) =>
                typeof cell === 'object' ? (
                  <td key={ci} colSpan={cell.colSpan} className="py-1.5 px-2 text-left text-text-muted">
                    {cell.text}
                  </td>
                ) : (
                  <td key={ci} className={`py-1.5 px-2 ${ci === 0 ? 'text-left text-text' : 'text-right font-mono tabular-nums text-text-muted'}`}>{cell}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ChartCard({ title, children, table }: { title: string; children: React.ReactNode; table: React.ReactNode }) {
  const { t } = useTranslation('numbers')
  const [showTable, setShowTable] = useState(false)
  return (
    <div className="border border-border rounded-sm bg-surface p-4">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-sm font-medium text-text">{title}</h3>
        <div className="flex items-center gap-3">
          <Legend />
          <button
            type="button"
            onClick={() => setShowTable((v) => !v)}
            aria-label={t(showTable ? 'insights.showChart' : 'insights.showTable')}
            className="text-text-muted hover:text-text p-1 rounded-sm hover:bg-surface-hover transition-colors"
          >
            {showTable ? <ChartColumn size={13} /> : <Table2 size={13} />}
          </button>
        </div>
      </div>
      {showTable ? table : children}
    </div>
  )
}

export default function BudgetInsights({ budgetId }: { budgetId: number }) {
  const { t } = useTranslation('numbers')
  // The host page owns WHICH budget this view renders (its route param); the
  // ['budget', budgetId] entry is the same one the periods page queries, so
  // the shared cache serves both and archived budgets (absent from the
  // active-budgets list) still resolve here.
  const { data: budget } = useQuery({
    queryKey: ['budget', budgetId],
    queryFn: () => budgetsApi.get(budgetId),
  })
  const { data: currencies = [] } = useEnabledCurrencies()

  // Materialize + fetch the current period for monthly/N-week budgets.
  const { data: currentPeriod } = useQuery({
    queryKey: ['current-period', budgetId],
    queryFn: () => budgetsApi.currentPeriod(budgetId!),
    enabled: !!budgetId && budget?.cadence !== 'custom',
    retry: false,
  })

  const historyEnabled = !!budgetId && (budget?.cadence === 'custom' || !!currentPeriod)
  const { data: history, isPlaceholderData } = useQuery({
    queryKey: ['budget-history', budgetId, currentPeriod?.id ?? null],
    queryFn: () => reportsApi.budgetHistory(budgetId!, 6),
    enabled: historyEnabled,
    placeholderData: (prev) => prev,
  })

  const periods = useMemo(() => history?.periods ?? [], [history])
  const currentPeriodId = currentPeriod?.id ?? periods[periods.length - 1]?.id ?? null

  const { data: summary } = useQuery({
    queryKey: ['budget-summary', budgetId, currentPeriodId],
    queryFn: () => reportsApi.budgetSummary(budgetId!, currentPeriodId!),
    enabled: !!budgetId && !!currentPeriodId,
    placeholderData: (prev) => prev,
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
    <div className="mt-6">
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
              <StatTile label={t('insights.plannedPeriodLabel', { period: summary ? displayPeriodName(summary.period) : t('insights.currentPeriodFallback') })} value={totals ? formatAmount(planned) : '—'} sub={currency ?? undefined} subTone="muted" />
              <StatTile
                label={t('insights.spent')}
                value={totals ? formatAmount(actual) : '—'}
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
              <StatTile label={t('insights.remaining')} value={totals ? formatAmount(remaining) : '—'} sub={currency ?? undefined} subTone={remaining < 0 ? 'bad' : 'muted'} />
            </>
          )}
        </div>

        <div className="border border-border rounded-sm bg-surface p-4">
          {summaryPending ? <div className="h-8 bg-surface-muted rounded-sm animate-pulse" /> : <SpendMeter planned={planned} actual={actual} />}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ChartCard
            title={t('insights.byCategoryTitle')}
            table={<DataTable head={[t('insights.colCategory'), t('insights.colPlanned'), t('insights.colSpent'), t('insights.colRemaining')]} rows={categoryTableRows} />}
          >
            <CategoryBars items={summary?.items ?? []} currency={currency ?? ''} loading={summaryPending} />
          </ChartCard>
          <ChartCard
            title={t('insights.byPeriodTitle')}
            table={<DataTable head={[t('insights.colPeriod'), t('insights.colPlanned'), t('insights.colSpent')]} rows={periodTableRows} />}
          >
            <PeriodColumns periods={periods} currency={currency ?? ''} currentPeriodId={currentPeriodId} cadence={budget?.cadence} loading={historyPending} />
          </ChartCard>
        </div>
      </div>
    </div>
  )
}
