import { useQuery } from '@tanstack/react-query'
import { budgetsApi, reportsApi } from '../api/client'
import { wsKey, wsPlaceholder } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { parseAmountNumber } from '../utils/amountInput'
import { useBudgets } from './useDomain'

/** The budget Home speaks about (the workspace's default one, else the first)
 *  with its current period and that period's summary. The Home summary and the
 *  budget card both read it, so their figures cannot differ. */
export function useHomeBudget() {
  const { workspace } = useWorkspace()
  const { data: budgets = [], isLoading: budgetsLoading } = useBudgets(false)
  const budget = budgets.find((b) => b.id === workspace?.default_budget_id) ?? budgets[0] ?? null
  const budgetId = budget?.id ?? null

  const { data: currentPeriod, isError: periodError } = useQuery({
    queryKey: wsKey(workspace?.id, ['current-period', budgetId]),
    queryFn: () => budgetsApi.currentPeriod(budgetId!),
    // Data-presence gate: `budget?.cadence !== 'custom'` alone is TRUE while
    // budget is undefined and fires a doomed GET on every visit.
    enabled: budget != null && budget.cadence !== 'custom',
    retry: false,
  })

  // Same family key as the detail page and the history view, so the periods
  // page's delete invalidations and every save refresh Home too.
  const { data: summary, isError: summaryError } = useQuery({
    queryKey: wsKey(workspace?.id, ['budget-summary', budgetId, currentPeriod?.id ?? null]),
    queryFn: () => reportsApi.budgetSummary(budgetId!, currentPeriod!.id),
    enabled: budgetId != null && currentPeriod != null,
    // The workspace check keeps a switch from showing the previous
    // workspace's figures while the new workspace's summary loads.
    placeholderData: wsPlaceholder(workspace?.id),
  })

  // A period has a plan only when some category carries a planned amount
  // above zero: the summary also lists categories with spending but no plan,
  // and a row planned at zero is no plan either.
  const hasPlan = summary?.items.some((i) => (parseAmountNumber(i.planned) ?? 0) > 0) ?? false

  return { budget, budgetId, budgetsLoading, currentPeriod, periodFailed: periodError || summaryError, summary, hasPlan }
}
