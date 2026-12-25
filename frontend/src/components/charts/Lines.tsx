import { useTranslation } from 'react-i18next'
import { formatAmount } from '../../utils/format'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { axisScale, compact, scaleY } from './ticks'
import { useAxisLabels } from './useAxisLabels'
import { type ChartSeries, type HiddenSeries } from './ChartCard'
import { ChartDetails, Tooltip, useChartDetails, useTip, type DetailRow } from './ChartDetails'

/** One plotted value of the running series: the axis label at it and the
 *  exact cumulative total (formatted from that string; only the geometry
 *  parses a float). `ariaLabel` is the full name the tooltip title and
 *  the screen-reader label use when the axis label itself is an
 *  abbreviation (an axis of bare day numbers). */
export interface LinePoint {
  label: string
  value: string
  ariaLabel?: string
}

/** A dashed neutral reference line (a plan or a comparison): its own
 *  legend key, its label, and one exact value per point. Detail rows read
 *  a line's values by point index (day-aligned with the main series), so
 *  a line may also run LONGER than the points: its polyline then spans
 *  its own full length across the axis (an even-pace plan reaches the
 *  period's last day beyond the data's last point). */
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
 * A cumulative series as a line (a running total over periods, months or
 * days), with dashed neutral lines for plans or comparisons riding the
 * same scale. The main line takes its series (key, label, color) from
 * the caller so legend and marks stay one decision; neutral lines draw
 * neutral and dashed - they are references, never data. Honors a legend's
 * hidden set for all of them; a point opens its filtered transactions on
 * click (touch: the details line under the chart).
 *
 * `axisSlots` counts the x slots the axis spans when the data covers only
 * part of it (a pace chart's days run through today while the axis spans
 * the whole period): every series maps value index i to slot i, so the
 * main line ends at today's slot and a longer neutral line runs past it
 * to its own last slot. An axis caller keeps its labels short (day
 * numbers) and passes '' for the points between them - the labels sit at
 * their point's slot with no track to wrap in, so sparseness is what
 * keeps them from overlapping.
 *
 * Never draws without data: an empty point list and an all-zero visible
 * scale each render their sentence (the same keys the paired charts use).
 */
export default function Lines({ points, series, neutrals, hidden, loading, hrefFor, axisSlots }: {
  points: LinePoint[]
  series: ChartSeries
  neutrals?: NeutralLine[]
  hidden: HiddenSeries
  loading: boolean
  hrefFor?: (index: number) => string
  axisSlots?: number
}) {
  const { t } = useTranslation('numbers')
  const isTouch = useIsTouch()
  const { containerRef, tip, setTip, show } = useTip()
  const { selected, activate, scopeId, marksAttr } = useChartDetails()
  const { labelRef, showsLabel, labelClass } = useAxisLabels(points.length)
  const showMain = !hidden.has(series.key)
  const visibleNeutrals = (neutrals ?? []).filter((n) => !hidden.has(n.key))

  const pointTitle = (point: LinePoint) => point.ariaLabel ?? point.label
  const pointAria = (point: LinePoint) => `${pointTitle(point)} ${formatAmount(point.value)}`
  const valueRows = (index: number): DetailRow[] => [
    ...(showMain ? [{ label: series.label, value: formatAmount(points[index].value), color: series.color }] : []),
    ...visibleNeutrals
      // A comparison line can end before the data does (its period was
      // shorter): past its last value it contributes no detail row.
      .filter((n) => n.values[index] !== undefined)
      .map((n) => ({ label: n.label, value: formatAmount(n.values[index]), color: NEUTRAL })),
  ]
  const showTip = (target: HTMLElement, index: number) => {
    if (isTouch) return
    show(target, pointTitle(points[index]), valueRows(index))
  }
  const openPoint = (index: number) => {
    activate({ title: pointTitle(points[index]), rows: valueRows(index), href: hrefFor ? hrefFor(index) : undefined })
  }

  if (loading) return <div className="h-44 bg-surface-muted rounded-sm animate-pulse" />

  if (points.length === 0)
    return <p className="text-sm text-text-muted py-6 text-center">{t('insights.noPeriodsYet')}</p>

  // Only the visible lines scale the chart. Every visible value at zero:
  // the axis would show fractions with no line to read against it. Negative
  // values open the axis downwards.
  const visibleValues = [
    ...(showMain ? points.map((p) => parseFloat(p.value)) : []),
    ...visibleNeutrals.flatMap((n) => n.values.map((v) => parseFloat(v))),
  ]
  if (visibleValues.every((v) => v === 0)) return <p className="text-sm text-text-muted py-6 text-center">{t('insights.noFigures')}</p>

  const scale = axisScale(Math.min(...visibleValues), Math.max(...visibleValues))
  const { ticks } = scale
  // The x slot of a value in viewBox coordinates; a single slot sits
  // mid-plot. Each series maps its own value index to a slot, so a
  // shorter series ends at its own last slot and a longer one runs past
  // the data's. Labels in equal tracks want their points at the track
  // centers; an axisSlots chart places its labels at the points and spans
  // the plot from edge to edge.
  const slots = axisSlots ?? points.length
  const centered = axisSlots === undefined || slots === 1
  const slotX = (index: number) => (centered ? ((index + 0.5) / slots) * 100 : (index / (slots - 1)) * 100)
  const slotWidthPct = centered ? 100 / slots : 100 / (slots - 1)
  const pointY = (value: number) => scaleY(scale, value, PLOT_H)
  const linePoints = (values: number[]) => values.map((v, i) => `${slotX(i)},${pointY(v)}`).join(' ')
  const mainValues = points.map((p) => parseFloat(p.value))
  const neutralValues = visibleNeutrals.map((n) => n.values.map((v) => parseFloat(v)))

  return (
    <div>
      <div ref={containerRef} {...marksAttr} className="relative">
        {tip && <Tooltip tip={tip} />}
        <div className="flex">
          {/* y ticks */}
          <div className="relative w-10 shrink-0" style={{ height: PLOT_H }}>
            {ticks.map((tick) => (
              <span key={tick} className="absolute right-1.5 -translate-y-1/2 text-[9px] font-mono tabular-nums text-text-muted" style={{ top: pointY(tick) }}>
                {compact(tick)}
              </span>
            ))}
          </div>
          {/* plot */}
          <div className="relative flex-1 border-b border-border" style={{ height: PLOT_H }}>
            {ticks.map((tick) => (
              <div key={tick} className="absolute left-0 right-0 border-t border-border/60" style={{ top: pointY(tick) }} />
            ))}
            {scale.min < 0 && <div className="absolute left-0 right-0 border-t border-text-muted/60" style={{ top: pointY(0) }} />}
            <svg className="absolute inset-0 h-full w-full overflow-visible" viewBox={VIEW_BOX} preserveAspectRatio="none" aria-hidden="true">
              {neutralValues.map((values, ni) => (
                <polyline
                  key={visibleNeutrals[ni].key}
                  points={linePoints(values)}
                  fill="none"
                  stroke={NEUTRAL}
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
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
                  style={{ left: `${slotX(i)}%`, top: pointY(mainValues[i]), transform: 'translate(-50%, -50%)', background: series.color }}
                />
              ))}
            {points.map((p, i) => (
              <div
                key={i}
                tabIndex={0}
                aria-label={pointAria(p)}
                className="absolute top-0 h-full -translate-x-1/2 outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover rounded-sm cursor-pointer"
                style={{ left: `${slotX(i)}%`, width: `${slotWidthPct}%` }}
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
        {/* x labels. The default chart centers one label per point in an
            equal track, so a long label wraps inside its track. An axis
            that spans more slots than there are points has no track per
            point - each label sits at its point's slot, and short labels
            (day numbers) can't overlap because the caller leaves the rest
            empty. */}
        {axisSlots === undefined ? (
          <div className="flex">
            <div className="w-10 shrink-0" />
            <div ref={labelRef} className="grid flex-1 mt-1" style={pointGrid(points.length)}>
              {points.map((p, i) => (
                <div key={i} className={`min-w-0 text-center text-[10px] font-mono text-text-muted ${labelClass}`}>
                  {showsLabel(i) ? p.label : null}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex">
            <div className="w-10 shrink-0" />
            <div className="relative flex-1 mt-1 h-4">
              {points.map((p, i) =>
                p.label === '' ? null : (
                  <div
                    key={i}
                    className="absolute top-0 -translate-x-1/2 whitespace-nowrap text-center text-[10px] font-mono text-text-muted"
                    style={{ left: `${slotX(i)}%` }}
                  >
                    {p.label}
                  </div>
                ),
              )}
            </div>
          </div>
        )}
      </div>
      {selected && <ChartDetails selection={selected} scope={scopeId} />}
    </div>
  )
}
