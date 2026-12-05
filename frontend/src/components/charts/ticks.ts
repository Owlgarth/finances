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

/** The tick values for an axis scaled to `max`: quarters of a round maximum
 *  are not round (1250, 3750 on a 5K axis), so the step rides the same
 *  ladder as the maximum and every tick lands on a round number. */
export function axisTicks(max: number): number[] {
  const step = niceStep(max)
  return Array.from({ length: Math.round(max / step) }, (_, i) => (i + 1) * step)
}
