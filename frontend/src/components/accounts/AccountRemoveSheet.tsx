import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { accountsApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { deferDeleteCleanup, invalidateFamilyAfterDelete } from '../../api/queryClient'
import type { Account } from '../../types'
import { useAccounts } from '../../hooks/useDomain'
import { formatAmount, subtractAmounts } from '../../utils/format'
import { getApiErrorMessage } from '../../utils/errors'
import ConfirmDialog from '../common/ConfirmDialog'
import Modal from '../common/Modal'
import UndoToast from '../common/UndoToast'
import { destructiveButtonClass, secondaryButtonClass } from '../common/formStyles'

interface AccountRemoveSheetProps {
  /** The account being removed: named by the title; its archived state
      picks whether Archive is offered. */
  account: Account
  /** Runs once the delete succeeded - the caller owns the aftermath beyond
      the shared invalidations and toast (the record page navigates back to
      the list). */
  onDeleted?: () => void
  onClose: () => void
}

/**
 * The account remove sheet - one sheet for Archive and Delete, opened from
 * an accounts-list card's more-actions button or the account page's Remove
 * menu entry. It shows what the account holds before offering anything: an
 * account with no records can be deleted outright (behind a short confirm),
 * one with records lists the counts and offers Archive instead, since
 * archiving keeps the history while taking the account out of the totals.
 * A non-zero balance states the amount that leaves the totals either way.
 *
 * Mount-per-use modal shape (the category delete sheet's): the caller
 * renders it only while an account is latched, so the usage query re-seeds
 * on every open with zero open-effects.
 */
export default function AccountRemoveSheet({ account, onDeleted, onClose }: AccountRemoveSheetProps) {
  const { t } = useTranslation('accounts')
  const { workspace } = useWorkspace()
  const queryClient = useQueryClient()
  const [confirmOpen, setConfirmOpen] = useState(false)

  // What the account holds. Mounted only while the sheet is open, so the
  // fetch runs once per open session; keyed inside the ['accounts'] family
  // so account changes refresh it.
  const { data: usage } = useQuery({
    queryKey: wsKey(workspace?.id, ['accounts', 'usage', account.id]),
    queryFn: () => accountsApi.usage(account.id),
  })
  // The default-handover line names the successor, which is an active
  // account in this currency - the shared active list entry has it.
  const { data: accounts = [] } = useAccounts()

  // The archive refreshes the list family and the balances the totals
  // strips read. The delete path cannot use this: its family refresh must
  // skip the deleted account's own keys while the hosts unmount, so it
  // calls invalidateFamilyAfterDelete instead.
  const refreshAfterRemoval = () => {
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['accounts']) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['current-balances']) })
  }

  const deleteMutation = useMutation({
    mutationFn: () => accountsApi.delete(account.id),
    onSuccess: () => {
      toast.success(t('toast.deleted'))
      // Close and navigate first: the sheet unmounts and (on the record
      // page host) the page leaves the route in the commit these updates
      // schedule - the cache batch must wait for that commit
      // (deferDeleteCleanup's docblock).
      onClose()
      onDeleted?.()
      // The route change is a transition render, so the record page (and
      // the sheet itself) can still be mounted for several frames after
      // the URL changed: the family refresh must not match this account's
      // own keys, or a still-subscribed observer refetches the deleted id
      // and logs a 404 (invalidateFamilyAfterDelete's docblock). The
      // deferred batch drops those keys once the hosts really unmounted.
      invalidateFamilyAfterDelete(wsKey(workspace?.id, ['accounts']), [
        wsKey(workspace?.id, ['accounts', 'usage', account.id]),
        wsKey(workspace?.id, ['accounts', 'detail', account.id]),
      ])
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['current-balances']) })
      deferDeleteCleanup([
        wsKey(workspace?.id, ['accounts', 'usage', account.id]),
        wsKey(workspace?.id, ['accounts', 'detail', account.id]),
      ])
    },
    onError: (error) => {
      // Destructive confirm with nothing to correct: the dialog closes in
      // both paths; the sheet stays open beside the counts.
      setConfirmOpen(false)
      toast.error(getApiErrorMessage(error, t('toast.deleteFailed')))
    },
  })

  const archiveMutation = useMutation({
    mutationFn: () => accountsApi.setArchive(account.id, true),
    onSuccess: (updated) => {
      refreshAfterRemoval()
      onClose()
      // The archive is already stored, so Undo sends the reverse request
      // instead of cancelling one. Five seconds is the delete window's
      // length (hooks/useDeferredDelete.tsx); past it the toast is gone
      // and the archive stands. The toast outlives this sheet, so the
      // undo calls the api client directly instead of a mounted mutation.
      const toastId = `account-archived-${account.id}`
      const handover = accounts.find((a) => a.id === updated.new_default_account_id)
      toast.success(
        <UndoToast
          message={
            handover ? (
              <span className="flex flex-col gap-0.5">
                <span>{t('accountPage.toast.archived')}</span>
                <span>{t('removeSheet.defaultMoved', { name: handover.name, code: account.currency_code })}</span>
              </span>
            ) : (
              t('accountPage.toast.archived')
            )
          }
          onUndo={() => {
            toast.dismiss(toastId)
            accountsApi
              .setArchive(account.id, false)
              .then(() => {
                queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['accounts']) })
                queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['current-balances']) })
              })
              // The Undo runs the reverse of an archive, so a failure here
              // cannot say "archive" - the copy names the neutral outcome.
              .catch((error) => toast.error(getApiErrorMessage(error, t('toast.updateFailed'))))
          }}
        />,
        { duration: 5000, id: toastId },
      )
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('toast.archiveFailed'))),
  })

  // Count phrases for the families that hold records; an account with no
  // records at all takes the can_delete branch, so this list never ends
  // up empty.
  const countPhrases: string[] = []
  if (usage) {
    if (usage.transaction_count > 0) countPhrases.push(t('removeSheet.countTransactions', { count: usage.transaction_count }))
    const transferCount = usage.transfer_in_count + usage.transfer_out_count
    if (transferCount > 0) countPhrases.push(t('removeSheet.countTransfers', { count: transferCount }))
    if (usage.planned_count > 0) countPhrases.push(t('removeSheet.countPlanned', { count: usage.planned_count }))
    if (usage.recurring_count > 0) countPhrases.push(t('removeSheet.countRecurring', { count: usage.recurring_count }))
  }
  // Exact cents, never a float compare: a zero balance stays out of the
  // left-out-of-the-totals warning.
  const hasBalance = usage != null && subtractAmounts(usage.balance, '0') !== '0.00'

  return (
    <>
      <Modal
        open
        onClose={onClose}
        size="sm"
        className="p-6"
        title={t('removeSheet.title', { name: account.name })}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className={secondaryButtonClass}>
              {t('formActions.cancel')}
            </button>
            {usage == null ? null : usage.can_delete ? (
              /* Chains into the confirm dialog - the outline-destructive
                  variant is that case's register. */
              <button
                type="button"
                onClick={() => setConfirmOpen(true)}
                disabled={deleteMutation.isPending}
                className={destructiveButtonClass}
              >
                {t('accountCard.delete')}
              </button>
            ) : !account.is_archived ? (
              /* Reversible (the toast carries Undo), so it stays in the
                  neutral register instead of a destructive fill. */
              <button
                type="button"
                onClick={() => archiveMutation.mutate()}
                disabled={archiveMutation.isPending}
                className={secondaryButtonClass}
              >
                {t('accountCard.archive')}
              </button>
            ) : null}
          </div>
        }
      >
        {usage == null ? (
          /* Counts not in yet: no action is offered while the sheet has
              not shown what the removal would touch. */
          <div className="h-4 bg-surface-muted rounded-sm animate-pulse mb-4" />
        ) : usage.can_delete ? (
          <p className="text-sm text-text mb-4">{t('removeSheet.noRecords')}</p>
        ) : (
          <p className="text-sm text-text mb-3">{countPhrases.join(', ')}</p>
        )}
        {usage != null && !account.is_archived && usage.recurring_count > 0 && (
          <p className="text-xs text-text-muted mb-4">{t('removeSheet.rulesWait')}</p>
        )}
        {usage != null && hasBalance && (
          <p className="text-xs text-text-muted mb-4">
            {t('removeSheet.leftOutOfTotals', { amount: formatAmount(usage.balance, usage.currency_code) })}
          </p>
        )}
      </Modal>
      {/* Rendered after the sheet's Modal: both overlays sit at the shared
          z-modal level, so DOM order (and the mount-order Escape stack)
          closes the confirm first. */}
      <ConfirmDialog
        isOpen={confirmOpen}
        title={t('confirmDelete.title')}
        message={t('confirmDelete.message', { name: account.name })}
        isPending={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  )
}
