import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import Skeleton from '../common/Skeleton'
import EmptyState from '../common/EmptyState'
import ConfirmDialog from '../common/ConfirmDialog'
import { destructiveButtonClass, secondaryButtonClass } from '../common/formStyles'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { usePendingInvitations, useInvitationMutations } from '../../hooks/useWorkspaceInvitations'
import { formatFullDate } from '../../utils/format'
import type { WorkspaceInvitation } from '../../types'

/** The workspace page's Invitations section: the pending email invitations
 *  with Resend (rotates the link and restarts the expiry) and Revoke (the
 *  emailed link stops working at once). Owner/admin only - the page gates
 *  the section in its list, and the backend 403s the endpoint either way. */
export default function PendingInvitations() {
  const { t } = useTranslation('members')
  const { workspace } = useWorkspace()
  const workspaceId = workspace?.id
  const { data: invitations, isLoading, error } = usePendingInvitations(workspaceId)
  // Unreachable without a workspace: the workspace page returns null
  // before rendering any section body.
  const { resend, revoke } = useInvitationMutations(workspaceId!)
  const [revoking, setRevoking] = useState<WorkspaceInvitation | null>(null)

  if (isLoading) {
    return <InvitationsSkeleton />
  }
  if (error) return <div className="text-negative p-4">{t('invitations.loadError')}</div>

  return (
    <div>
      {invitations && invitations.length > 0 ? (
        <ul className="bg-surface rounded-sm border border-border divide-y divide-border">
          {invitations.map((invitation) => (
            <li key={invitation.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-text truncate">{invitation.email}</div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
                  <span>{t(`roles.${invitation.role}`, { defaultValue: invitation.role })}</span>
                  <span>{t('invitations.sentAt', { date: formatFullDate(invitation.created_at) })}</span>
                  <span>{t('invitations.expiresAt', { date: formatFullDate(invitation.expires_at) })}</span>
                </div>
              </div>
              <div className="flex gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => resend.mutate(invitation.id)}
                  disabled={resend.isPending}
                  className={secondaryButtonClass}
                >
                  {t('invitations.resend')}
                </button>
                <button
                  type="button"
                  onClick={() => setRevoking(invitation)}
                  disabled={revoke.isPending}
                  className={destructiveButtonClass}
                >
                  {t('invitations.revoke')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState message={t('invitations.empty')} />
      )}

      {/* Revoke confirmation: nothing to correct, so it closes on both
          outcomes - the per-call onSettled owns the close. */}
      <ConfirmDialog
        isOpen={!!revoking}
        title={t('revokeConfirm.title')}
        message={revoking ? t('revokeConfirm.message', { email: revoking.email }) : ''}
        isPending={revoke.isPending}
        onConfirm={() => revoking && revoke.mutate(revoking.id, { onSettled: () => setRevoking(null) })}
        onCancel={() => setRevoking(null)}
      />
    </div>
  )
}

function InvitationsSkeleton() {
  return (
    <div className="bg-surface rounded-sm border border-border divide-y divide-border">
      {Array.from({ length: 3 }).map((_, i) => (
        <div key={i} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="space-y-1.5 min-w-0">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-3 w-64 max-w-full" />
          </div>
          <div className="flex gap-2 shrink-0">
            <Skeleton className="h-8 w-24" />
            <Skeleton className="h-8 w-24" />
          </div>
        </div>
      ))}
    </div>
  )
}
