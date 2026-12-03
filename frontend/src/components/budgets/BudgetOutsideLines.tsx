import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { formatAmount, subtractAmounts } from '../../utils/format'

interface BudgetOutsideLinesProps {
  /** Uncategorized expenses in the period for the viewed currency (the
   *  summary's per-currency outside-the-budget record); null hides the
   *  line - no record for this currency, or both figures are zero. */
  uncategorizedSpending: string | null
  /** Distinct uncategorized transactions behind the spending figure. */
  uncategorizedCount: number | null
  /** Activity deep link carrying the same filter the figures count. */
  uncategorizedUrl: string
  /** Income received in the period for the viewed currency. The host
   *  passes it on the main budget only (and only when non-zero); null
   *  hides the line. */
  income: string | null
  /** The ledger's exact planned column total for the same currency -
   *  "not planned" is income minus this. */
  plannedTotal: string
}

/** The two summary lines under the budget ledger: spending outside every
 *  category (a link into the filtered Activity list) and, on the main
 *  budget, income against what is planned. Exact money strings in, exact
 *  subtraction for the "not planned" figure; a negative result renders in
 *  the warning text color. Carries no margin of its own - the host owns
 *  spacing (the phone mount sits in a space-y stack, the desktop one in a
 *  margin wrapper). */
export default function BudgetOutsideLines({
  uncategorizedSpending,
  uncategorizedCount,
  uncategorizedUrl,
  income,
  plannedTotal,
}: BudgetOutsideLinesProps) {
  const { t } = useTranslation('budgets')
  if (uncategorizedSpending === null && income === null) return null
  // String-sign check: subtractAmounts never emits '-0.00', so a leading
  // minus is exactly "planned beyond income".
  const notPlanned = income !== null ? subtractAmounts(income, plannedTotal) : null
  return (
    <div className="px-3 text-xs text-text-muted space-y-1">
      {uncategorizedSpending !== null && (
        <div>
          <Link to={uncategorizedUrl} className="text-primary hover:text-primary-hover">
            {t('detail.notInAnyBudget')}:{' '}
            <span className="font-mono tabular-nums">{formatAmount(uncategorizedSpending)}</span>{' '}
            {t('detail.uncategorizedCount', { count: uncategorizedCount ?? 0 })}
          </Link>
        </div>
      )}
      {income !== null && notPlanned !== null && (
        <div>
          {t('detail.incomeThisPeriod')}{' '}
          <span className="font-mono font-medium tabular-nums text-text">{formatAmount(income)}</span>
          {' · '}
          {t('detail.colPlanned')}{' '}
          <span className="font-mono font-medium tabular-nums text-text">{formatAmount(plannedTotal)}</span>
          {' · '}
          {t('detail.notPlanned')}{' '}
          <span className={notPlanned.startsWith('-')
            ? 'font-mono font-medium tabular-nums text-warning-text'
            : 'font-mono font-medium tabular-nums text-text'}>
            {formatAmount(notPlanned)}
          </span>
        </div>
      )}
    </div>
  )
}
