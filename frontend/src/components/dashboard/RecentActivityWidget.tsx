import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Receipt } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { transactionsApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useMultiCurrency } from '../../hooks/useDomain'
import { formatAmount, formatQuickPickDate } from '../../utils/format'
import { categoryText } from '../../utils/transactionItems'
import { PAGE_SIZE_OPTIONS } from '../../utils/pageSize'

// Hoisted so the JSX call site carries no string literal (lint rule: JSX
// expression containers must not hold raw literals; this is a variant
// selector, not UI text).
const SHORT_DATE_VARIANT = 'date' as const

export default function RecentActivityWidget() {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('dashboard')
  const { t: tTransactions } = useTranslation('transactions')
  const multiCurrency = useMultiCurrency()
  // Same family entry the old Home card used: every transaction save's
  // ['transactions'] invalidation keeps refreshing this widget. The backend
  // page-size allowlist starts at PAGE_SIZE_OPTIONS[0] (a disallowed value
  // silently falls back to a full default page), so the request takes the
  // floor and the six-row cap is a client-side slice.
  const { data, isLoading } = useQuery({
    queryKey: wsKey(workspace?.id, ['transactions', 'recent']),
    queryFn: () => transactionsApi.getAll({ ordering: '-date', page_size: PAGE_SIZE_OPTIONS[0] }),
  })
  const items = (data?.items ?? []).slice(0, 6)

  return (
    <div className="border border-border rounded-sm bg-surface p-4">
      <div className="flex items-center justify-between min-h-8 pointer-coarse:min-h-[44px] mb-3">
        <h3 className="min-w-0 text-sm font-medium text-text flex items-center gap-2">
          <Receipt size={14} strokeWidth={1.5} /> {t('recent.title')}
        </h3>
        <Link to="/transactions" className="shrink-0 whitespace-nowrap text-xs text-primary hover:text-primary-hover touch-hit">{t('viewAll')}</Link>
      </div>
      {isLoading ? (
        <div className="space-y-2">{[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="h-9 bg-surface-muted rounded-sm animate-pulse" />)}</div>
      ) : items.length === 0 ? (
        <p className="text-sm text-text-muted">{t('recent.empty')}</p>
      ) : (
        <div className="space-y-2">
          {items.map((tx) => (
            <Link
              key={tx.id}
              to={`/transactions/${tx.id}`}
              className="flex items-center justify-between gap-2 text-sm rounded-sm hover:bg-surface-hover transition-colors px-1.5 -mx-1.5"
            >
              <span className="min-w-0">
                <span className="block text-text truncate">{tx.description}</span>
                <span className="block text-xs text-text-muted truncate">
                  {formatQuickPickDate(tx.date, SHORT_DATE_VARIANT)}
                  {categoryText(tx, tTransactions) != null && ` · ${categoryText(tx, tTransactions)}`}
                </span>
              </span>
              <span className={`shrink-0 font-mono whitespace-nowrap ${tx.type === 'income' ? 'text-positive-text' : tx.type === 'expense' ? 'text-negative-text' : 'text-text'}`}>
                {tx.type === 'expense' ? '−' : tx.type === 'income' ? '+' : ''}{formatAmount(tx.amount)} {multiCurrency ? tx.currency_code : ''}
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}
