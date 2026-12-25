import { getNumberStyle } from '../../utils/format'

/* Compact axis numbers per numberStyle. 'fr-FR' supplies the eu shape:
   NBSP grouping + ',' decimal + neutral Latin compact suffixes (k, M),
   independent of the UI language (number format is its own preference). */
const COMPACT_FMTS: Record<'en' | 'eu', Intl.NumberFormat> = {
  en: new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }),
  eu: new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 }),
}

/** Compact axis label for a tick value or a bar's inline number. */
export function compact(value: string | number): string {
  return COMPACT_FMTS[getNumberStyle()].format(typeof value === 'number' ? value : parseFloat(value))
}

/** Round up to 1/2/5 × 10^k - clean axis maximum. */
export function niceMax(max: number): number {
  if (max <= 0) return 1
  const exp = 10 ** Math.floor(Math.log10(max))
  const f = max / exp
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * exp
}

/** Tick step on the same 1/2/5 × 10^k ladder as niceMax's maximum, sized so
 *  a chart gets four or five ticks and every tick lands on a round number. */
export function niceStep(max: number): number {
  const exp = 10 ** Math.floor(Math.log10(max))
  const f = max / exp
  return (f <= 1 ? 0.2 : f <= 2 ? 0.5 : f <= 5 ? 1 : 2) * exp
}

/** An axis range with its round tick values. */
export interface AxisScale {
  min: number
  max: number
  ticks: number[]
}

/**
 * The axis for values between `low` and `high`. It always includes zero.
 * Without negative values it is the zero-based axis of axisTicks, with no
 * tick on the baseline. With negative values both ends land on a multiple
 * of one shared step, and zero is one of the ticks.
 *
 * Worked examples (docblock examples are the contract - ticks.test.ts pins
 * them; keep them in sync if the behavior ever changes):
 *   axisScale(0, 900)      === { min: 0, max: 1000, ticks: [200, 400, 600, 800, 1000] }
 *   axisScale(-3000, 900)  === { min: -3000, max: 1000, ticks: [-3000, -2000, -1000, 0, 1000] }
 *   axisScale(-3000, -100) === { min: -3000, max: 0, ticks: [-3000, -2000, -1000, 0] }
 */
export function axisScale(low: number, high: number): AxisScale {
  if (low >= 0) {
    const max = niceMax(Math.max(high, 1))
    return { min: 0, max, ticks: axisTicks(max) }
  }
  const step = Math.max(niceStep(niceMax(-low)), high > 0 ? niceStep(niceMax(high)) : 0)
  const first = -Math.ceil(-low / step)
  const last = high > 0 ? Math.ceil(high / step) : 0
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step)
  return { min: first * step, max: last * step, ticks }
}

/** A value's distance from the top of a plot `height` pixels tall. */
export function scaleY(scale: AxisScale, value: number, height: number): number {
  return ((scale.max - value) / (scale.max - scale.min)) * height
}

/** The tick values for an axis scaled to `max`: quarters of a round maximum
 *  are not round (1250, 3750 on a 5K axis), so the step rides the same
 *  ladder as the maximum and every tick lands on a round number. */
export function axisTicks(max: number): number[] {
  const step = niceStep(max)
  return Array.from({ length: Math.round(max / step) }, (_, i) => (i + 1) * step)
}
