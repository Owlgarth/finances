import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { PiggyBank, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import Modal from '../components/common/Modal'
import ConfirmDialog from '../components/common/ConfirmDialog'
import EmptyState from '../components/common/EmptyState'
import PeriodFormModal from '../components/modals/budgets/PeriodFormModal'
import CurrencySetField from '../components/currencies/CurrencySetField'
import BudgetCard from '../components/budgets/BudgetCard'
import WorkspaceSettingsPanel from '../components/layout/WorkspaceSettingsPanel'
import PageHeader from '../components/layout/PageHeader'
import { budgetsApi, workspacesApi } from '../api/client'
import type { Budget } from '../types'
import IconColorPicker from '../components/common/IconColorPicker'
import { useBudgets } from '../hooks/useDomain'
import { useIsTouch } from '../hooks/useBreakpoint'
import { usePermissions } from '../hooks/usePermissions'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { getApiErrorMessage } from '../utils/errors'
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../components/common/formStyles'

// Mount-per-use (PeriodFormModal's contract): fields seed from `budget` in
// the useState initializers, so the caller renders this component ONLY while
// the form is open (unmount on close). That remount re-seeds state per open
// with zero open-effects.
function EditBudgetModal({ budget, onClose, onManageCurrencies }: { budget: Budget; onClose: () => void; onManageCurrencies?: () => void }) {
  const { t } = useTranslation('budgets')
  const queryClient = useQueryClient()
  // No autofocus on touch - don't yank the keyboard up over a fresh modal.
  const isTouch = useIsTouch()
  const [name, setName] = useState(budget.name)
  const [icon, setIcon] = useState<string | null>(budget.icon ?? null)
  const [color, setColor] = useState<string | null>(budget.color ?? null)
  // Single order-significant source of truth (index 0 = shown first): the
  // field appends new picks at the end and removes deselections; only its
  // arrow list reorders.
  const [currencyCodes, setCurrencyCodes] = useState<string[]>(budget.currency_codes)

  const mutation = useMutation({
    mutationFn: () => budgetsApi.update(budget.id, { name: name.trim(), icon, color, currency_codes: currencyCodes }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['budgets'] })
      // The detail page switcher reads ['budget', id].
      queryClient.invalidateQueries({ queryKey: ['budget', budget.id] })
      toast.success(t('editForm.updated'))
      onClose()
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('editForm.updateFailed'))),
  })

  return (
    <Modal open onClose={onClose} className="p-6 max-h-[90vh] overflow-y-auto" title={t('editForm.title')}>
      <form onSubmit={(e) => { e.preventDefault(); if (!name.trim()) return toast.error(t('editForm.nameRequired')); mutation.mutate() }} className="space-y-4">
        <div>
          <label htmlFor="budget-edit-name" className={labelClass}>{t('editForm.nameLabel')}</label>
          <input id="budget-edit-name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} autoFocus={!isTouch} />
        </div>
        <IconColorPicker
          icon={icon}
          color={color}
          name={name}
          onChange={(next) => { setIcon(next.icon); setColor(next.color) }}
        />
        <CurrencySetField value={currencyCodes} onChange={setCurrencyCodes} onManageCurrencies={onManageCurrencies} />
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className={secondaryButtonClass}>{t('editForm.cancel')}</button>
          <button type="submit" disabled={mutation.isPending} className={primaryButtonClass}>
            {mutation.isPending ? t('editForm.saving') : t('editForm.save')}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export default function BudgetsPage() {
  const { t } = useTranslation('budgets')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { canManageAccounts, canManageCurrencies } = usePermissions()
  const [showArchived, setShowArchived] = useState(false)
  const { data: budgets = [], isLoading } = useBudgets(showArchived)
  const { workspace } = useWorkspace()
  const [editing, setEditing] = useState<Budget | null>(null)
  const [deleting, setDeleting] = useState<Budget | null>(null)
  // Workspace settings opened from the currency field's manage bridge; the
  // panel instance renders LAST so it stacks above the still-open modal.
  const [settingsOpen, setSettingsOpen] = useState(false)
  const openSettings = () => setSettingsOpen(true)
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

  const deleteMutation = useMutation({
    mutationFn: (id: number) => budgetsApi.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['budgets'] })
      queryClient.invalidateQueries({ queryKey: ['workspace-categories'] })
      toast.success(t('deleted'))
      setDeleting(null)
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, t('deleteFailed')))
      setDeleting(null)
    },
  })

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
      ) : budgets.length === 0 ? (
        <EmptyState
          icon={<PiggyBank size={48} strokeWidth={1.5} className="text-text-muted/30" />}
          heading={t('noBudgetsYet')}
          message={t('definition')}
          action={canManageAccounts ? { label: t('setUpBudget'), onClick: openNewBudget } : undefined}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {budgets.map((b) => (
            <BudgetCard
              key={b.id}
              budget={b}
              isMain={b.id === effectiveMainId}
              onEdit={setEditing}
              onDelete={setDeleting}
              onAddPeriod={openPeriodModal}
            />
          ))}
        </div>
      )}

      <div className="mt-4">
        <label className="inline-flex items-center gap-2 text-xs text-text-muted cursor-pointer max-sm:min-h-[44px]">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          {t('showArchived')}
        </label>
      </div>

      {/* Mount-per-use (EditBudgetModal docblock): the conditional render is
          the open state; closing unmounts and the next open re-seeds. */}
      {editing && (
        <EditBudgetModal
          budget={editing}
          onClose={() => setEditing(null)}
          onManageCurrencies={canManageCurrencies ? openSettings : undefined}
        />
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
      <ConfirmDialog
        isOpen={!!deleting}
        title={t('deleteDialog.title')}
        message={t('deleteDialog.message', { name: deleting?.name })}
        onConfirm={() => deleting && deleteMutation.mutate(deleting.id)}
        onCancel={() => setDeleting(null)}
        isPending={deleteMutation.isPending}
      />
      <WorkspaceSettingsPanel isOpen={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  )
}
