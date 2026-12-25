import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { workspaceInvitationsApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import { getApiErrorMessage } from '../utils/errors'

/** The workspace's pending email invitations: the list query plus the
 *  resend/revoke mutations, with their invalidations and toasts, in one
 *  module so every consumer shares the cache keys. The Invitations section
 *  renders the list; the invite form invalidates it when an unknown
 *  address gets invited. Workspace-scoped: the key carries the workspace id
 *  at position 0 (wsKey), so a switch can never serve another workspace's
 *  list and the switch purge drops the left workspace's entry; nothing
 *  joins the user-scoped keep-set. */

export function usePendingInvitations(workspaceId: number | undefined) {
  return useQuery({
    queryKey: wsKey(workspaceId, ['workspace-invitations']),
    queryFn: () => workspaceInvitationsApi.list(workspaceId!),
    enabled: !!workspaceId,
  })
}

export function useInvitationMutations(workspaceId: number) {
  const { t } = useTranslation('members')
  const queryClient = useQueryClient()

  const resend = useMutation({
    mutationFn: (invitationId: number) => workspaceInvitationsApi.resend(workspaceId, invitationId),
    onSuccess: () => {
      // The link was rotated; nothing else on screen changes until the
      // invitee accepts, so the refetched (unchanged) list is the only
      // refresh needed.
      queryClient.invalidateQueries({ queryKey: wsKey(workspaceId, ['workspace-invitations']) })
      toast.success(t('toasts.invitationSent'))
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('toasts.resendFailed'))),
  })

  const revoke = useMutation({
    mutationFn: (invitationId: number) => workspaceInvitationsApi.revoke(workspaceId, invitationId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: wsKey(workspaceId, ['workspace-invitations']) })
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('toasts.revokeFailed'))),
  })

  return { resend, revoke }
}
