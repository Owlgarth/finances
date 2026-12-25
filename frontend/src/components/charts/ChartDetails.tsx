import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useIsTouch } from '../../hooks/useBreakpoint'

/* One value row of the fine-pointer tooltip or the touch details line: the
   series label, the formatted amount, and the series color for the swatch
   (omitted for rows without a series, e.g. a reference line keeps its own
   neutral color). */
export interface DetailRow {
  label: string
  value: string
  color?: string
}

export interface TipState {
  x: number
  y: number
  title: string
  rows: DetailRow[]
}

/* Floating values beside a mark. The fine-pointer path only - on touch a
   tap shows the details line inside the card instead, because a floating
   tooltip cannot be dismissed by a second touch and blocks the marks under
   it. Positions itself inside the nearest positioned chart container. */
export function Tooltip({ tip }: { tip: TipState }) {
  const ref = useRef<HTMLDivElement>(null)
  // Before paint: how far the centered box must move to stay inside the
  // chart. A custom property, so React's own style writes never undo it.
  useLayoutEffect(() => {
    const el = ref.current
    const host = el?.offsetParent
    if (!el || !host) return
    const half = el.offsetWidth / 2
    const center = Math.max(half, Math.min(tip.x, host.clientWidth - half))
    el.style.setProperty('--tip-shift', `${center - tip.x}px`)
  }, [tip])
  return (
    <div
      ref={ref}
      className="absolute z-10 pointer-events-none bg-surface border border-border rounded-sm px-2.5 py-2 text-xs"
      style={{ left: tip.x, top: tip.y, transform: 'translate(calc(-50% + var(--tip-shift, 0px)), calc(-100% - 6px))' }}
    >
      <p className="text-text-muted mb-1 whitespace-nowrap">{tip.title}</p>
      {tip.rows.map((r) => (
        <p key={r.label} className="flex items-center gap-1.5 whitespace-nowrap">
          <span className="inline-block w-2.5 h-[3px] rounded-full" style={{ background: r.color }} />
          <span className="font-mono font-medium text-text">{r.value}</span>
          <span className="text-text-muted">{r.label}</span>
        </p>
      ))}
    </div>
  )
}

/* Marks a chart's interactive region for the outside-tap clear below; the
   value scopes the exemption to ONE chart, so a tap on another chart's
   marks still clears this one's selection. */
const CHART_MARKS_ATTR = 'data-chart-marks'

/** Attach the returned ref to a chart's positioned container so hover
 *  tooltips position against it. */
export function useTip() {
  const containerRef = useRef<HTMLDivElement>(null)
  const [tip, setTip] = useState<TipState | null>(null)
  const show = (target: HTMLElement, title: string, rows: DetailRow[]) => {
    const host = containerRef.current
    if (!host) return
    const rect = target.getBoundingClientRect()
    const hostRect = host.getBoundingClientRect()
    setTip({ x: rect.left - hostRect.left + rect.width / 2, y: rect.top - hostRect.top, title, rows })
  }
  return { containerRef, tip, setTip, show }
}

/** What a selected mark shows in the details line under the chart. */
export interface ChartSelection {
  title: string
  rows: DetailRow[]
  /** The filtered transactions this mark drills into; absent = no action. */
  href?: string
}

/**
 * Mark activation and the touch selection behind the details line.
 *
 * On a fine pointer, activating a mark navigates straight to its filtered
 * transactions (hover has already shown the values, so a click is one step
 * less than on touch); on touch it selects the mark and the chart renders
 * the returned `selected` through `ChartDetails` under the chart. A tap
 * anywhere outside the chart's own marks or its open line clears the
 * selection - the listener watches click, not pointerdown, because a scroll
 * gesture starts with a pointerdown too and must not clear it.
 */
export function useChartDetails() {
  const isTouch = useIsTouch()
  const navigate = useNavigate()
  const scopeId = useId()
  const [selected, setSelected] = useState<ChartSelection | null>(null)
  useEffect(() => {
    if (!selected) return
    const own = `[${CHART_MARKS_ATTR}="${scopeId}"], [data-chart-selection="${scopeId}"]`
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Element | null
      if (target?.closest(own)) return
      setSelected(null)
    }
    document.addEventListener('click', onDocClick)
    return () => document.removeEventListener('click', onDocClick)
  }, [selected, scopeId])
  const activate = (selection: ChartSelection) => {
    if (isTouch) setSelected(selection)
    else if (selection.href) navigate(selection.href)
  }
  // Spread on the chart's marks container: it stamps the scoped exemption
  // attribute the outside-tap clear matches.
  const marksAttr = { [CHART_MARKS_ATTR]: scopeId }
  return { selected, activate, scopeId, marksAttr }
}

/* The details line inside the card, under the chart: the selected mark's
   values and, when the mark drills into transactions, the action. `scope`
   is the useId from useChartDetails - the outside-tap clear exempts only
   the line of its own chart. */
export function ChartDetails({ selection, scope }: { selection: ChartSelection; scope: string }) {
  const { t } = useTranslation('numbers')
  return (
    <div
      data-chart-selection={scope}
      className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border pt-2 text-xs"
    >
      <span className="text-text-muted">{selection.title}</span>
      {selection.rows.map((row) => (
        <span key={row.label} className="flex items-center gap-1.5">
          {row.color && <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: row.color }} />}
          <span className="font-mono font-medium text-text">{row.value}</span>
          <span className="text-text-muted">{row.label}</span>
        </span>
      ))}
      {selection.href && (
        <Link to={selection.href} className="ml-auto shrink-0 text-primary hover:text-primary-hover touch-hit">
          {t('charts.showTransactions')}
        </Link>
      )}
    </div>
  )
}
