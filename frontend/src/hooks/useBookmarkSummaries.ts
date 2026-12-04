import { useTranslation } from 'react-i18next'
import { useAccounts, useBudgets, useMultiCurrency, useWorkspaceCategories } from './useDomain'
import { useTags } from './useTags'
import { SUMMARY_TYPE_VALUES, type BookmarkSummaryLookups } from '../utils/bookmarkSummary'

/**
 * Domain lookups for the bookmark plain-words summaries: the workspace
 * facet lists plus the pre-localized labels describeView/suggestName
 * read, built once and shared by the Bookmarks page rows, the save/edit
 * form and the sidebar tooltip. Every query reuses the cache entry the
 * list pages' filter editors read (same keys), so bookmark summaries add
 * no fetch shape of their own. Callers add the described row's own
 * denormalized names (budgetName/accountName/currencyCode) on top.
 */
export function useBookmarkSummaryLookups(): BookmarkSummaryLookups {
  const { t: tCommon } = useTranslation('common')
  const { t: tTransactions } = useTranslation('transactions')
  const { data: accounts = [] } = useAccounts()
  const { data: budgets = [] } = useBudgets(false)
  const { data: categories = [] } = useWorkspaceCategories(false)
  const { data: tags = [] } = useTags()
  const multiCurrency = useMultiCurrency()
  return {
    accounts,
    budgets,
    categories,
    tags,
    multiCurrency,
    selectedCount: (count) => tCommon('multiSelect.selectedCount', { count }),
    typeLabels: Object.fromEntries(
      SUMMARY_TYPE_VALUES.map((value) => [value, tTransactions(`type.${value}`)]),
    ),
    uncategorizedLabel: tTransactions('listFilters.uncategorized'),
  }
}
