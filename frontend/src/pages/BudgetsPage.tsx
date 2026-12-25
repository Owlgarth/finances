import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { PiggyBank, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import EmptyState from '../components/common/EmptyState'
import PeriodFormModal from '../components/modals/budgets/PeriodFormModal'
import BudgetCard from '../components/budgets/BudgetCard'
import PageHeader from '../components/layout/PageHeader'
import { workspacesApi } from '../api/client'
import type { Budget } from '../types'
import { useBudgets } from '../hooks/useDomain'
import { usePermissions } from '../hooks/usePermissions'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { getApiErrorMessage } from '../utils/errors'
import { primaryButtonClass } from '../components/common/formStyles'

export default function BudgetsPage() {
  const { t } = useTranslation('budgets')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { canManageAccounts } = usePermissions()
  const [showArchived, setShowArchived] = useState(false)
  // One archived-inclusive query feeds both lists: the toggle swaps which
  // derivation renders instead of swapping the query key, and the archived
  // count decides whether the toggle shows at all (an empty archive has
  // nothing to reveal). Active-only consumers filter is_active at their own
  // derivation, like the budget detail page's categories.
  const { data: allBudgets = [], isLoading } = useBudgets(true)
  // Memoized because the active list feeds the first-visit auto-save
  // effect's dep array: a fresh filter() reference per render would re-run
  // it on every render (the ref latch makes that harmless, but the runs
  // are still waste).
  const budgets = useMemo(() => allBudgets.filter((b) => b.is_active), [allBudgets])
  const archivedCount = allBudgets.length - budgets.length
  const visibleBudgets = showArchived ? allBudgets : budgets
  const { workspace } = useWorkspace()
  // Add-period modal (mount-per-use, PeriodFormModal docblock): the
  // per-session key forces a fresh remount so the modal's lazy useState
  // initializers re-run - add-after-add on the same budget opens fresh
  // defaults, not stale state. The nonce also covers a batched
  // close-then-open in one tick (the null gap never renders), where the
  // id alone would reuse the mounted instance.
  const [periodModalBudget, setPeriodModalBudget] = useState<Budget | null>(null)
  const [periodModalNonce, setPeriodModalNonce] = useState(0)
  const openPeriodModal = (b: Budget) => {
    setPeriodModalBudget(b)
    setPeriodModalNonce((n) => n + 1)
  }

  // Make main: saves the budget as the workspace's default, which the
  // transaction form preselects. This instance exists for the first-visit
  // auto-save below; the cards' own Make main buttons run their own
  // mutation. The workspace refetch repaints every reader of
  // default_budget_id. (mutate is destructured because it is the stable
  // handle the auto-save effect lists in its deps.)
  const { mutate: setMainBudget } = useMutation({
    mutationFn: ({ workspaceId, budgetId }: { workspaceId: number; budgetId: number }) =>
      workspacesApi.setDefaultBudget(workspaceId, budgetId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['workspace-current'] })
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('makeMainFailed'))),
  })

  // The main budget: the workspace's saved default, or - until that first
  // save happens - the first active budget, shown as main so the cards
  // agree with what the transaction form actually preselects.
  const effectiveMainId = workspace?.default_budget_id ?? budgets.find((b) => b.is_active)?.id ?? null

  // First admin visit persists the fallback above: with budgets loaded and
  // no saved default, the first active budget is saved as main once.
  // Viewers never fire the write. The ref latch guards a double-fire while
  // the workspace refetch is in flight; after success the saved default
  // disarms the guard and the latch is moot. A failure stays quiet on this
  // visit (the error toast already reported it, and the shown fallback is
  // unaffected); the next admin visit retries because the guard re-arms.
  const attemptedMainSave = useRef<number | null>(null)
  useEffect(() => {
    if (!canManageAccounts || workspace == null) return
    if (workspace.default_budget_id != null) return
    const firstActive = budgets.find((b) => b.is_active)
    if (!firstActive || attemptedMainSave.current === firstActive.id) return
    attemptedMainSave.current = firstActive.id
    setMainBudget({ workspaceId: workspace.id, budgetId: firstActive.id })
  }, [budgets, workspace, canManageAccounts, setMainBudget])

  const openNewBudget = () => navigate('/budgets/new')

  return (
    <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
      <PageHeader
        title={t('title')}
        actions={
          canManageAccounts && (
            <button type="button" onClick={openNewBudget} className={primaryButtonClass}>
              <Plus size={13} className="inline mr-1" /> {t('newBudget')}
            </button>
          )
        }
        showAccountActions
      />
      {/* The one-sentence budget definition shown wherever budgets are
          listed, directly under the title like the members page's
          context line - pulled into the header row's bottom margin so it
          stays coupled to it. */}
      <p className="text-sm text-text-muted -mt-4 mb-6 max-w-3xl">{t('definition')}</p>

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">{[0, 1].map((i) => <div key={i} className="h-20 bg-surface-muted rounded-sm animate-pulse" />)}</div>
      ) : visibleBudgets.length === 0 ? (
        <EmptyState
          icon={<PiggyBank size={48} strokeWidth={1.5} className="text-text-muted/30" />}
          heading={t('noBudgetsYet')}
          message={t('noBudgetsHint')}
          action={canManageAccounts ? { label: t('setUpBudget'), onClick: openNewBudget } : undefined}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {visibleBudgets.map((b) => (
            <BudgetCard
              key={b.id}
              budget={b}
              isMain={b.id === effectiveMainId}
              onAddPeriod={openPeriodModal}
            />
          ))}
        </div>
      )}

      {archivedCount > 0 && (
        <div className="mt-4">
          <label className="inline-flex items-center gap-2 text-xs text-text-muted cursor-pointer max-sm:min-h-[44px]">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            {t('showArchived')}
          </label>
        </div>
      )}

      {periodModalBudget && (
        <PeriodFormModal
          key={`add-${periodModalBudget.id}-${periodModalNonce}`}
          mode="add"
          budgetId={periodModalBudget.id}
          period={null}
          onClose={() => setPeriodModalBudget(null)}
        />
      )}
    </div>
  )
}
