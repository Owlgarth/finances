import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'

import { recurringTransactionsApi } from '../api/client'
import { deferDeleteCleanup, invalidateFamilyAfterDelete } from '../api/queryClient'
import { getApiErrorMessage } from '../utils/errors'

/** Deletes a recurring rule, optionally with its pending planned rows. Every
 *  host of the delete confirm (the list, the rule page, the rule panel) shares
 *  the request, the refetches and the toasts. What happens next on screen
 *  (closing the confirm, leaving the deleted rule's route) stays with the
 *  host: pass it as the per-call callbacks of mutate, which run after these. */
export function useRecurringRuleDelete() {
  const { t } = useTranslation('planned')
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: number; deletePending: boolean }) =>
      recurringTransactionsApi.delete(input.id, input.deletePending),
    onSuccess: (_result, input) => {
      toast.success(t('recurring.deleted'))
      // The hosts' per-call callbacks (closing the confirm, leaving the
      // deleted rule's route) run after this hook-level callback. The
      // route change is a transition render, so the deleting host can
      // still hold the dead id's detail observer for several frames after
      // the URL changed: the family refresh must not match it
      // (invalidateFamilyAfterDelete's docblock), and the deferred batch
      // drops the dead entry once the hosts really unmounted
      // (deferDeleteCleanup's docblock).
      invalidateFamilyAfterDelete(['recurring'], [['recurring', 'detail', input.id]])
      // delete_pending can remove planned rows, so both lists refetch.
      queryClient.invalidateQueries({ queryKey: ['planned'] })
      queryClient.invalidateQueries({ queryKey: ['budget-summary'] })
      deferDeleteCleanup([['recurring', 'detail', input.id]])
    },
    onError: (error) => { toast.error(getApiErrorMessage(error, t('recurring.deleteFailed'))) },
  })
}
