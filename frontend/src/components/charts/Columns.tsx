import { useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import type { BudgetHistoryPeriod, Cadence } from '../../types'
import { displayPeriodName, formatAmount, formatMonthShort, formatMonthYear } from '../../utils/format'
import { monthRange } from '../../utils/dates'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { axisTicks, compact, niceMax } from './ticks'
import { SERIES_1, SERIES_2, type HiddenSeries } from './ChartCard'
import { ChartDetails, Tooltip, useChartDetails, useTip, type DetailRow } from './ChartDetails'

/* The chart keeps the newest eight columns: more would make a phone's
   column narrower than a bar pair. */
const COLUMN_CAP = 8

/* A label track narrower than a label's longest WORD breaks the word in
   the middle: the labels wrap, and once a track is under one word wide
   the break-words last resort eats the word itself. The widest word any
   locale's month label carries is the uk abbreviation `листоп.` - seven
   JetBrains Mono characters, about 42px at the labels' 10px - so a track
   is floored at the word plus a little air, and the column count shrinks
   to whatever still fits the measured plot. Labels that also carry a
   year keep wrapping at their space onto a second line. */
const MIN_LABEL_TRACK = 44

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
 * At most `cap` columns are kept, the newest ones - the shared COLUMN_CAP,
 * or fewer when a narrow plot cannot fit that many label words (Columns
 * derives the cap from the measured plot width). newestHiddenMonth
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
 *   a narrower cap keeps the newest columns and names the newest cut one:
 *     withMonthGaps([Aug 2026, Sep 2026, Nov 2026], 'monthly', 2)
 *       === { columns: [gap '2026-10-01', period Nov], newestHiddenMonth: '2026-09-01' }
 *   weekly and custom cadence: the periods as they are, newestHiddenMonth null
 *   no periods: { columns: [], newestHiddenMonth: null }
 */
export function withMonthGaps(
  periods: BudgetHistoryPeriod[],
  cadence: Cadence | undefined,
  cap: number = COLUMN_CAP,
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

  const cut = Math.max(0, all.length - cap)
  const firstHidden = cut > 0 ? all[cut - 1] : null
  return {
    columns: cut > 0 ? all.slice(cut) : all,
    newestHiddenMonth: firstHidden === null ? null : monthStart(columnDate(firstHidden)),
  }
}

/** Grouped columns: planned vs actual per period, oldest first. A monthly
 *  budget's months without a period keep an empty, labeled column. Draws
 *  the paired-chart series keys 'planned' and 'actual', honoring a legend's
 *  hidden set; a period column opens its filtered transactions on click
 *  (touch: the details line under the chart). */
export default function Columns({ periods, currency, currentPeriodId, cadence, loading, hidden, hrefFor }: {
  periods: BudgetHistoryPeriod[]
  currency: string
  currentPeriodId: number | null
  cadence: Cadence | undefined
  loading: boolean
  hidden: HiddenSeries
  hrefFor?: (period: BudgetHistoryPeriod) => string
}) {
  const { t } = useTranslation('numbers')
  const isTouch = useIsTouch()
  const { containerRef, tip, setTip, show } = useTip()
  const { selected, activate, scopeId, marksAttr } = useChartDetails()
  const showPlanned = !hidden.has('planned')
  const showActual = !hidden.has('actual')

  // The plot's measured width decides how many columns stay: each track
  // must keep room for the widest label word (MIN_LABEL_TRACK). Until the
  // first measurement lands the shared COLUMN_CAP stands. The observer's
  // callback is the only writer - the effect below seeds nothing itself,
  // and the observer's first notification delivers the width before the
  // next paint.
  const [plotWidth, setPlotWidth] = useState<number | null>(null)
  const labelGridRef = useRef<HTMLDivElement>(null)
  const widthCap = plotWidth === null ? COLUMN_CAP : Math.max(1, Math.floor(plotWidth / MIN_LABEL_TRACK))

  const { columns, newestHiddenMonth } = withMonthGaps(periods, cadence, Math.min(COLUMN_CAP, widthCap))
  const hasGap = columns.some((column) => column.kind === 'gap')
  // A label carries its year only when its column is not in the current
  // one, and only on a chart of more than one column.
  const withYear = (column: HistoryColumn) => columns.length > 1 && Number(columnDate(column).slice(0, 4)) !== new Date().getFullYear()
  // A gap has no figures: it adds nothing to the scale. The money values
  // stay exact strings - they are formatted from those, and only the
  // geometry (heights, scale peak) parses a float.
  const figures = (column: HistoryColumn) =>
    column.kind === 'gap'
      ? { planned: '0', actual: '0' }
      : {
          planned: column.period.totals[currency]?.planned ?? '0',
          actual: column.period.totals[currency]?.actual ?? '0',
        }
  const valueRows = (column: HistoryColumn): DetailRow[] => {
    const f = figures(column)
    return [
      ...(showPlanned ? [{ label: t('insights.seriesPlanned'), value: formatAmount(f.planned), color: SERIES_1 }] : []),
      ...(showActual ? [{ label: t('insights.seriesSpent'), value: formatAmount(f.actual), color: SERIES_2 }] : []),
    ]
  }
  const showTip = (target: HTMLElement, column: HistoryColumn, title: string, rows: DetailRow[]) => {
    if (isTouch || column.kind === 'gap') return
    show(target, title, rows)
  }

  // Every column at zero (a gap carries nothing; a hidden series does not
  // scale the chart): the floored scale would draw an axis of fractions
  // with no bar to read against it. Computed before the early returns so
  // the branch flags can key the measurement effect below.
  const peak = Math.max(...columns.flatMap((column) => {
    const f = figures(column)
    return [
      ...(showPlanned ? [parseFloat(f.planned)] : []),
      ...(showActual ? [parseFloat(f.actual)] : []),
    ]
  }))
  const hasColumns = columns.length > 0
  const hasFigures = peak > 0

  // The label grid exists only in the chart branch below, so the observer
  // re-arms whenever a branch flag flips (loading, empty, all zero). DOM
  // setup only in the effect body: the width arrives through the observer
  // callback, never as a state seed here.
  useEffect(() => {
    const grid = labelGridRef.current
    if (!grid) return
    const observer = new ResizeObserver(() => setPlotWidth(grid.clientWidth))
    observer.observe(grid)
    return () => observer.disconnect()
  }, [loading, hasColumns, hasFigures])

  if (loading) return <div className="h-44 bg-surface-muted rounded-sm animate-pulse" />

  if (!hasColumns) return <p className="text-sm text-text-muted py-6 text-center">{t('insights.noPeriodsYet')}</p>

  // The peak covers the shown window only: at a narrow width the cap can
  // cut columns that carry figures, so the empty-window sentence names the
  // periods shown rather than claiming the budget has no figures at all.
  if (!hasFigures) return <p className="text-sm text-text-muted py-6 text-center">{t('insights.noFigures')}</p>

  const max = niceMax(Math.max(peak, 1))
  const ticks = axisTicks(max)
  const PLOT_H = 150

  return (
    <div>
      <div ref={containerRef} {...marksAttr} className="relative">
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
                    className="flex items-end justify-center gap-[2px] h-full outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover transition-colors cursor-pointer"
                    onClick={() => activate({ title: displayPeriodName(period), rows: valueRows(column), href: hrefFor?.(period) })}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        activate({ title: displayPeriodName(period), rows: valueRows(column), href: hrefFor?.(period) })
                      }
                    }}
                    onPointerMove={(e) => showTip(e.currentTarget, column, displayPeriodName(period), valueRows(column))}
                    onPointerLeave={() => setTip(null)}
                    onFocus={(e) => showTip(e.currentTarget, column, displayPeriodName(period), valueRows(column))}
                    onBlur={() => setTip(null)}
                  >
                    {showPlanned && (
                      <div className="w-[14px] rounded-t-sm" style={{ height: `${(parseFloat(planned) / max) * 100}%`, background: SERIES_1 }} />
                    )}
                    {showActual && (
                      <div className="w-[14px] rounded-t-sm" style={{ height: `${(parseFloat(actual) / max) * 100}%`, background: SERIES_2 }} />
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
        {/* x labels */}
        <div className="flex">
          <div className="w-10 shrink-0" />
          <div ref={labelGridRef} className="grid flex-1 mt-1" style={columnGrid(columns.length)}>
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
      {selected && <ChartDetails selection={selected} scope={scopeId} />}
    </div>
  )
}
