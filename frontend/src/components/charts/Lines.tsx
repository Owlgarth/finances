import { useTranslation } from 'react-i18next'
import { formatAmount } from '../../utils/format'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { axisTicks, compact, niceMax } from './ticks'
import { type ChartSeries, type HiddenSeries } from './ChartCard'
import { ChartDetails, Tooltip, useChartDetails, useTip, type DetailRow } from './ChartDetails'

/** One plotted value of the running series: the axis label at it and the
 *  exact cumulative total (formatted from that string; only the geometry
 *  parses a float). */
export interface LinePoint {
  label: string
  value: string
}

/** The dashed neutral reference line (a plan or a comparison): its own
 *  legend key, its label, and one exact value per point. */
export interface NeutralLine {
  key: string
  label: string
  values: string[]
}

/* The neutral color of a dashed plan/comparison line - deliberately not a
   series token: a reference line must not read as data. */
const NEUTRAL = 'var(--color-text-muted)'

const PLOT_H = 150
/* The SVG's coordinate system: x runs 0..100 (percent), y is plot pixels,
   so a horizontal stretch never distorts stroke widths (non-scaling
   stroke). The template literal lives outside JSX: inside an attribute it
   would trip the no-literal-string lint. */
const VIEW_BOX = '0 0 100 150'

/* One equal track per point: a track keeps one width whatever its label,
   so a long label wraps instead of widening its column. Mirrors
   columnGrid in Columns.tsx - keep the two in sync. */
function pointGrid(count: number): React.CSSProperties {
  return { gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }
}

/**
 * A cumulative series as a line (a running total over periods or months),
 * with an optional dashed neutral line for the plan or the comparison
 * riding the same scale. The main line takes its series (key, label,
 * color) from the caller so legend and marks stay one decision; the
 * neutral line draws neutral and dashed - it is a reference, never data.
 * Honors a legend's hidden set for both; a point opens its filtered
 * transactions on click (touch: the details line under the chart).
 *
 * Never draws without data: an empty point list and an all-zero visible
 * scale each render their sentence (the same keys the paired charts use).
 */
export default function Lines({ points, series, neutral, hidden, loading, hrefFor }: {
  points: LinePoint[]
  series: ChartSeries
  neutral?: NeutralLine
  hidden: HiddenSeries
  loading: boolean
  hrefFor?: (index: number) => string
}) {
  const { t } = useTranslation('numbers')
  const isTouch = useIsTouch()
  const { containerRef, tip, setTip, show } = useTip()
  const { selected, activate, scopeId, marksAttr } = useChartDetails()
  const showMain = !hidden.has(series.key)
  const showNeutral = neutral !== undefined && !hidden.has(neutral.key)

  const pointAria = (point: LinePoint) => `${point.label} ${formatAmount(point.value)}`
  const valueRows = (index: number): DetailRow[] => [
    ...(showMain ? [{ label: series.label, value: formatAmount(points[index].value), color: series.color }] : []),
    ...(showNeutral && neutral ? [{ label: neutral.label, value: formatAmount(neutral.values[index]), color: NEUTRAL }] : []),
  ]
  const showTip = (target: HTMLElement, index: number) => {
    if (isTouch) return
    show(target, points[index].label, valueRows(index))
  }
  const openPoint = (index: number) => {
    activate({ title: points[index].label, rows: valueRows(index), href: hrefFor ? hrefFor(index) : undefined })
  }

  if (loading) return <div className="h-44 bg-surface-muted rounded-sm animate-pulse" />

  if (points.length === 0)
    return <p className="text-sm text-text-muted py-6 text-center">{t('insights.noPeriodsYet')}</p>

  // Only the visible lines scale the chart. Every visible value at zero:
  // the scale would floor at 1 and draw an axis of fractions with no line
  // to read against it.
  const peak = Math.max(
    ...(showMain ? points.map((p) => parseFloat(p.value)) : []),
    ...(showNeutral && neutral ? neutral.values.map((v) => parseFloat(v)) : []),
  )
  if (peak <= 0) return <p className="text-sm text-text-muted py-6 text-center">{t('insights.noFigures')}</p>

  const max = niceMax(Math.max(peak, 1))
  const ticks = axisTicks(max)
  // The x of a point in viewBox coordinates; a single point sits mid-plot.
  const pointX = (index: number) => (points.length === 1 ? 50 : (index / (points.length - 1)) * 100)
  const pointY = (value: number) => PLOT_H - (value / max) * PLOT_H
  const linePoints = (values: number[]) => values.map((v, i) => `${pointX(i)},${pointY(v)}`).join(' ')
  const mainValues = points.map((p) => parseFloat(p.value))
  const neutralValues = neutral !== undefined ? neutral.values.map((v) => parseFloat(v)) : []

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
            <svg className="absolute inset-0 h-full w-full overflow-visible" viewBox={VIEW_BOX} preserveAspectRatio="none" aria-hidden="true">
              {showNeutral && (
                <polyline
                  points={linePoints(neutralValues)}
                  fill="none"
                  stroke={NEUTRAL}
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                  vectorEffect="non-scaling-stroke"
                />
              )}
              {showMain && (
                <polyline
                  points={linePoints(mainValues)}
                  fill="none"
                  stroke={series.color}
                  strokeWidth={1.5}
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </svg>
            {/* Dots are HTML, not SVG shapes: the stretch that keeps strokes
                even would draw them as ellipses. */}
            {showMain &&
              points.map((_, i) => (
                <span
                  key={i}
                  className="absolute h-1.5 w-1.5 rounded-full"
                  style={{ left: `${pointX(i)}%`, top: pointY(mainValues[i]), transform: 'translate(-50%, -50%)', background: series.color }}
                />
              ))}
            {points.map((p, i) => (
              <div
                key={i}
                tabIndex={0}
                aria-label={pointAria(p)}
                className="absolute top-0 h-full -translate-x-1/2 outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover rounded-sm cursor-pointer"
                style={{ left: `${pointX(i)}%`, width: `${100 / points.length}%` }}
                onClick={() => openPoint(i)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    openPoint(i)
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
          <div className="grid flex-1 mt-1" style={pointGrid(points.length)}>
            {points.map((p, i) => (
              <div key={i} className="min-w-0 text-center text-[10px] font-mono whitespace-normal break-words text-text-muted">
                {p.label}
              </div>
            ))}
          </div>
        </div>
      </div>
      {selected && <ChartDetails selection={selected} scope={scopeId} />}
    </div>
  )
}
