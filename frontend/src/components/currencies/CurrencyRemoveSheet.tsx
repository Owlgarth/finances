import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { currenciesApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import type { CurrencyUsage } from '../../types'
import { useEnabledCurrencies } from '../../hooks/useDomain'
import { getApiErrorMessage } from '../../utils/errors'
import Modal from '../common/Modal'
import UndoToast from '../common/UndoToast'
import { secondaryButtonClass, solidNegativeButtonClass } from '../common/formStyles'

interface CurrencyRemoveSheetProps {
  /** The code being removed (latched by the row menu at click time). */
  code: string
  onClose: () => void
}

// Keep-in-sync twin of the usage-line builder in CurrenciesSettingsSection:
// the same phrase keys over the same counts, translated by each file's own
// t(). A third consumer is the trigger to extract into a shared module.
// `as const` keeps each key a literal, so the typed t() resolves them
// statically.
function usagePhrases(usage: CurrencyUsage) {
  const all = [
    { key: 'currencies.usageAccounts', count: usage.accounts },
    { key: 'currencies.usageCategoryBudgets', count: usage.category_budgets },
    { key: 'currencies.usageBudgets', count: usage.budgets.length },
    { key: 'currencies.usagePlanned', count: usage.planned_transactions },
    { key: 'currencies.usageTransactions', count: usage.transactions },
    { key: 'currencies.usageRules', count: usage.recurring_rules },
  ] as const
  return all.filter((p) => p.count > 0)
}

/**
 * The currency remove sheet - fetches the usage summary on open and routes
 * to exactly one of three cases before anything can be clicked:
 *
 * 1. Nothing references the code: Remove proceeds (no flag needed) and the
 *    success notice offers Undo - the undo re-enables and restores the
 *    pre-remove position with a reorder over the captured code list.
 * 2. Only budget currency lists hold it: Remove also clears those lists
 *    (remove_from_budgets) and names the budgets first. No Undo - the
 *    budget memberships it deleted are not restorable by re-enabling.
 * 3. Records reference it (accounts, transactions, plans, rules, category
 *    budgets): Remove is not offered at all - the sheet lists what uses it
 *    and offers Hide from new entries instead. On the main currency Hide
 *    drops too (hiding it is rejected server-side), leaving Cancel as the
 *    only action.
 *
 * A failing remove surfaces the server's own message, but with the
 * usage-first routing that is the race-only path.
 *
 * Mount-per-use modal shape: the caller's conditional render IS the
 * open/close mechanism, so the usage fetch re-seeds on every open.
 */
export default function CurrencyRemoveSheet({ code, onClose }: CurrencyRemoveSheetProps) {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('settings')
  const queryClient = useQueryClient()
  // The pre-remove arrangement for the undo's reorder, and the row's name
  // for context. Mounted only while the sheet is open, so this list is the
  // pre-remove state at the moment Remove is clicked.
  const { data: enabled = [] } = useEnabledCurrencies()

  // What references the code. Keyed inside the ['enabled-currencies']
  // family so the section's mutations refresh it too.
  const { data: usage } = useQuery({
    queryKey: wsKey(workspace?.id, ['enabled-currencies', 'usage', code]),
    queryFn: () => currenciesApi.usage(code),
  })

  // The three cases. Budget-list references never block by themselves -
  // they only add the also-removes note; every other family blocks.
  const blocksRemoval =
    usage != null &&
    (usage.accounts > 0 ||
      usage.category_budgets > 0 ||
      usage.planned_transactions > 0 ||
      usage.transactions > 0 ||
      usage.recurring_rules > 0)
  const budgetOnly = usage != null && !blocksRemoval && usage.budget_currencies > 0
  // The first enabled row is the main currency. Hiding it is rejected
  // server-side, so its blocked sheet drops the Hide offer and Cancel is
  // the only action - the row menu keeps its Hide item unreachable for
  // the same reason.
  const isMain = enabled[0]?.code === code

  const removeMutation = useMutation({
    mutationFn: (input: { removeFromBudgets: boolean; codesBefore: string[] }) =>
      currenciesApi.disable(code, input.removeFromBudgets),
    onSuccess: (_result, input) => {
      // Drop the sheet's own usage entry - the code is no longer enabled.
      queryClient.removeQueries({ queryKey: wsKey(workspace?.id, ['enabled-currencies', 'usage', code]) })
      // Set-changing removal refreshes both the enabled set and the
      // catalog view (a removed workspace custom becomes addable again).
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['enabled-currencies']) })
      queryClient.invalidateQueries({ queryKey: ['currency-catalog'] })
      onClose()
      if (input.removeFromBudgets) return
      // The plain remove is undone by re-enabling and reordering back to
      // the captured arrangement (the reorder payload is the full code
      // list). Five seconds is the delete window's length
      // (hooks/useDeferredDelete.tsx); the toast outlives this sheet, so
      // the undo calls the api client directly instead of a mounted
      // mutation.
      const toastId = `currency-removed-${code}`
      toast.success(
        <UndoToast
          message={t('currencies.removedToast', { code })}
          onUndo={() => {
            toast.dismiss(toastId)
            currenciesApi
              .enable(code)
              .then(() => currenciesApi.reorder(input.codesBefore))
              .then(() => {
                queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['enabled-currencies']) })
                queryClient.invalidateQueries({ queryKey: ['currency-catalog'] })
              })
              .catch((error) => toast.error(getApiErrorMessage(error, t('currencies.undoFailed', { code }))))
          }}
        />,
        { duration: 5000, id: toastId },
      )
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('currencies.removeFailed', { code }))),
  })

  const hideMutation = useMutation({
    mutationFn: () => currenciesApi.setHidden(code, true),
    onSuccess: () => {
      // Set- and order-preserving: only the list refetches, and the row's
      // hidden chip is the whole feedback - no success toast.
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['enabled-currencies']) })
      onClose()
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('currencies.hideFailed'))),
  })

  const handleRemove = (removeFromBudgets: boolean) => {
    removeMutation.mutate({ removeFromBudgets, codesBefore: enabled.map((c) => c.code) })
  }

  const countPhrases = usage ? usagePhrases(usage).map((p) => t(p.key, { count: p.count })) : []

  return (
    <Modal
      open
      onClose={onClose}
      title={t('currencies.removeSheetTitle', { code })}
      size="sm"
      className="p-6"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButtonClass}>
            {t('currencies.cancel')}
          </button>
          {usage != null && !blocksRemoval && (
            <button
              type="button"
              onClick={() => handleRemove(budgetOnly)}
              disabled={removeMutation.isPending}
              className={solidNegativeButtonClass}
            >
              {t('currencies.menuRemove')}
            </button>
          )}
          {usage != null && blocksRemoval && !isMain && (
            /* Reversible (Show again restores it), so it stays in the
                neutral register instead of a destructive fill. */
            <button
              type="button"
              onClick={() => hideMutation.mutate()}
              disabled={hideMutation.isPending}
              className={secondaryButtonClass}
            >
              {t('currencies.menuHide')}
            </button>
          )}
        </div>
      }
    >
      {usage == null ? (
        /* Usage not in yet: no action is offered while the sheet has not
            shown what the removal would touch. */
        <div className="h-4 bg-surface-muted rounded-sm animate-pulse mb-4" />
      ) : blocksRemoval ? (
        <div className="mb-4 space-y-2">
          <p className="text-sm text-text">{countPhrases.join(', ')}</p>
          <p className="text-xs text-text-muted">
            {t(isMain ? 'currencies.removeSheetKeptMain' : 'currencies.removeSheetKept', { code })}
          </p>
        </div>
      ) : budgetOnly ? (
        <p className="text-sm text-text mb-4">
          {t('currencies.removeSheetAlsoBudgets', {
            budgets: usage.budgets.map((b) => b.name).join(', '),
          })}
        </p>
      ) : (
        <p className="text-sm text-text mb-4">{t('currencies.removeSheetUnused', { code })}</p>
      )}
    </Modal>
  )
}
