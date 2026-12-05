import { Fragment, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useEnabledCurrencies } from '../../hooks/useDomain'
import { isZeroAmount } from '../../utils/calendarGrid'
import { formatAmount } from '../../utils/format'
import type { CalendarDayTotals } from '../../types'

// The range's figures in words, actuals first, then the pending plans,
// then the forecast - the same figure order and zero-figure rule as a
// day's totals line (the two surfaces read the same wire shape; this
// second copy stays until a third consumer forces the extraction).
const SUMMARY_FIGURES = [
  { key: 'spent', labelKey: 'totals.spent' },
  { key: 'received', labelKey: 'totals.received' },
  { key: 'to_pay', labelKey: 'totals.toPay' },
  { key: 'to_receive', labelKey: 'totals.toReceive' },
  { key: 'forecast', labelKey: 'totals.forecast' },
] as const

interface SummaryLine {
  currency: string
  parts: Array<{ label: string; amount: string }>
}

// Pure phrase builder over the owning namespace's translator (the
// day-totals precedent), so the component stays a renderer.
function describeRangeSummary(
  summary: Record<string, CalendarDayTotals>,
  t: TFunction<'calendar', undefined>,
): SummaryLine[] {
  const lines: SummaryLine[] = []
  for (const [currency, figures] of Object.entries(summary)) {
    const parts = SUMMARY_FIGURES
      .filter(({ key }) => !isZeroAmount(figures[key]))
      .map(({ key, labelKey }) => ({ label: t(labelKey), amount: formatAmount(figures[key]) }))
    if (parts.length > 0) lines.push({ currency, parts })
  }
  return lines
}

interface Props {
  /** The endpoint's whole-range per-currency totals - already scoped to
   *  the visible layers and filters (the server folds a hidden layer's
   *  figures out of the summary). */
  summary: Record<string, CalendarDayTotals>
}

/** The visible range's per-currency totals in words, one line per
 *  currency, the workspace's main currency first. Currencies beyond the
 *  first fold behind a "+N currencies" toggle - the fold is session
 *  state, not a saved facet. Every figure stays in its own currency;
 *  nothing is ever converted across the lines. */
export default function RangeSummary({ summary }: Props) {
  const { t } = useTranslation('calendar')
  const { data: currencies } = useEnabledCurrencies()
  const [expanded, setExpanded] = useState(false)

  // Main currency first: the enabled list's order IS the workspace's
  // currency order (position 0 = primary). A currency outside the enabled
  // list - spending that outlived its enablement - keeps the response
  // order after the known ones.
  const position = new Map((currencies ?? []).map((c, i) => [c.code, i]))
  const lines = describeRangeSummary(summary, t).sort((a, b) => {
    const pa = position.get(a.currency) ?? Number.MAX_SAFE_INTEGER
    const pb = position.get(b.currency) ?? Number.MAX_SAFE_INTEGER
    return pa - pb
  })

  // Nothing to render while loading or when every figure is zero.
  if (lines.length === 0) return null
  const foldedCount = lines.length - 1
  const visible = expanded ? lines : lines.slice(0, 1)

  return (
    <section aria-label={t('summary.aria')} className="mb-3">
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-text-muted">
        {visible.map((line) => (
          <p key={line.currency} className="flex flex-wrap items-baseline gap-x-2">
            {line.parts.map((part, i) => (
              <Fragment key={part.label}>
                {i > 0 && <span aria-hidden="true">·</span>}
                <span className="whitespace-nowrap">
                  {part.label} <span className="font-mono text-text">{part.amount}</span>
                </span>
              </Fragment>
            ))}
            <span className="font-mono text-text">{line.currency}</span>
          </p>
        ))}
      </div>
      {foldedCount > 0 && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="mt-1 text-xs text-primary hover:text-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
        >
          {expanded ? t('summary.fewerCurrencies') : t('summary.moreCurrencies', { count: foldedCount })}
        </button>
      )}
    </section>
  )
}
