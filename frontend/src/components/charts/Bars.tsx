import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { BudgetSummaryItem } from '../../types'
import { formatAmount, sumAmounts } from '../../utils/format'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { compact, niceMax } from './ticks'
import { SERIES_1, SERIES_2, type HiddenSeries } from './ChartCard'
import { ChartDetails, Tooltip, useChartDetails, useTip, type DetailRow } from './ChartDetails'

/** One bar pair's display row. The money values stay the exact backend
 *  strings - they are formatted from those, and only the geometry (widths,
 *  scale peak) parses a float. */
interface BarRow {
  /** The category behind the row; null for the aggregated Other row, which
   *  has no single transactions view to drill into. */
  item: BudgetSummaryItem | null
  name: string
  planned: string
  actual: string
}

/** Horizontal paired bars: planned vs actual per category (top 6 + Other).
 *  Draws the paired-chart series keys 'planned' and 'actual', honoring a
 *  legend's hidden set; a mark with a drill-down opens its filtered
 *  transactions on click (touch: the details line under the chart). */
export default function Bars({ items, currency, loading, hidden, hrefFor }: {
  items: BudgetSummaryItem[]
  currency: string
  loading: boolean
  hidden: HiddenSeries
  hrefFor?: (item: BudgetSummaryItem) => string
}) {
  const { t } = useTranslation('numbers')
  const isTouch = useIsTouch()
  const { containerRef, tip, setTip, show } = useTip()
  const { selected, activate, scopeId, marksAttr } = useChartDetails()
  const showPlanned = !hidden.has('planned')
  const showActual = !hidden.has('actual')

  const rows = useMemo<BarRow[]>(() => {
    const inCurrency = items.filter((i) => i.currency_code === currency)
    const sorted = [...inCurrency].sort((a, b) => parseFloat(b.planned) - parseFloat(a.planned) || parseFloat(b.actual) - parseFloat(a.actual))
    const top = sorted.slice(0, 6)
    const rest = sorted.slice(6)
    const result: BarRow[] = top.map((i) => ({ item: i, name: i.category_name, planned: i.planned, actual: i.actual }))
    if (rest.length > 0) {
      result.push({
        item: null,
        name: t('insights.otherCategory'),
        planned: sumAmounts(rest.map((i) => i.planned)),
        actual: sumAmounts(rest.map((i) => i.actual)),
      })
    }
    return result
  }, [items, currency, t])

  const valueRows = (r: BarRow): DetailRow[] => [
    ...(showPlanned ? [{ label: t('insights.seriesPlanned'), value: formatAmount(r.planned), color: SERIES_1 }] : []),
    ...(showActual ? [{ label: t('insights.seriesSpent'), value: formatAmount(r.actual), color: SERIES_2 }] : []),
  ]
  const rowSelection = (r: BarRow) => ({
    title: r.name,
    rows: valueRows(r),
    href: r.item && hrefFor ? hrefFor(r.item) : undefined,
  })
  const showTip = (target: HTMLElement, r: BarRow) => {
    if (isTouch) return
    show(target, r.name, valueRows(r))
  }
  const openRow = (r: BarRow) => activate(rowSelection(r))

  if (loading)
    return (
      <div className="space-y-3">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="h-4 bg-surface-muted rounded-sm animate-pulse" />
        ))}
      </div>
    )

  if (rows.length === 0) return <p className="text-sm text-text-muted py-6 text-center">{t('insights.noCategoriesWithData')}</p>

  // Every row at zero (over the visible series - a hidden series does not
  // scale the chart): the scale would floor at 1 and draw an axis of
  // fractions with no bar to read against it. The test mirrors niceMax's
  // own floor, so the sentence and the floor cannot disagree.
  const peak = Math.max(...rows.flatMap((r) => [
    ...(showPlanned ? [parseFloat(r.planned)] : []),
    ...(showActual ? [parseFloat(r.actual)] : []),
  ]))
  if (peak <= 0) return <p className="text-sm text-text-muted py-6 text-center">{t('insights.noFigures')}</p>

  const max = niceMax(peak)

  return (
    <div>
      <div ref={containerRef} {...marksAttr} className="relative space-y-2.5">
        {tip && <Tooltip tip={tip} />}
        {rows.map((r) => (
          <div
            key={r.name}
            tabIndex={0}
            aria-label={t('insights.rowAriaLabel', { name: r.name, planned: formatAmount(r.planned), spent: formatAmount(r.actual), currency })}
            className="flex items-center gap-2 group outline-hidden focus-visible:ring-2 focus-visible:ring-border-focus rounded-sm cursor-pointer"
            onClick={() => openRow(r)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                openRow(r)
              }
            }}
            onPointerMove={(e) => showTip(e.currentTarget, r)}
            onPointerLeave={() => setTip(null)}
            onFocus={(e) => showTip(e.currentTarget, r)}
            onBlur={() => setTip(null)}
          >
            <span className="w-24 shrink-0 text-xs text-text truncate">{r.name}</span>
            <div className="flex-1 min-w-0 border-l border-border pl-px pr-12 py-0.5 group-hover:bg-surface-hover rounded-r-sm transition-colors">
              {showPlanned && (
                <div className="h-[7px] rounded-r-sm" style={{ width: `${(parseFloat(r.planned) / max) * 100}%`, background: SERIES_1 }} />
              )}
              {showPlanned && showActual && <div className="h-[2px]" />}
              {showActual && (
                // The number hangs off the bar's end instead of sharing its
                // line, so it never shortens the bar; the track's right
                // padding is its room.
                <div className="relative h-[7px] rounded-r-sm" style={{ width: `${(parseFloat(r.actual) / max) * 100}%`, background: SERIES_2 }}>
                  <span className="absolute left-full top-1/2 ml-1.5 -translate-y-1/2 whitespace-nowrap text-[10px] font-mono text-text-muted leading-none">{compact(r.actual)}</span>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
      {selected && <ChartDetails selection={selected} scope={scopeId} />}
    </div>
  )
}
