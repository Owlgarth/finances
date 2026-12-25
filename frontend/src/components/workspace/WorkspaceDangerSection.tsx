import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { TriangleAlert } from 'lucide-react'
import { workspacesApi, workspaceMembersApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import { useAuth } from '../../contexts/AuthContext'
import { useWorkspace, userScopedQueryKeys } from '../../contexts/WorkspaceContext'
import { usePermissions } from '../../hooks/usePermissions'
import ConfirmDialog from '../common/ConfirmDialog'
import Modal from '../common/Modal'
import Select from '../common/Select'
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../common/formStyles'
import { getApiErrorMessage } from '../../utils/errors'
import type { WorkspaceMember } from '../../types'

// Shared destructive-button register for this section's rows (the negative
// outline look the old workspace sheet's delete button wore).
const dangerButtonClass =
  'flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-sm border border-negative/30 text-negative-text hover:bg-negative-bg transition-colors disabled:opacity-50'

// One action row: what the action does on the left, its button on the right
// (stacked on phones).
function ActionRow({ label, button }: { label: string; button: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-sm text-text-muted">{label}</p>
      {button}
    </div>
  )
}

/** The workspace page's Danger zone: transfer ownership, leave, delete.
 *  Transfer and delete belong to the owner alone; leaving is for everyone
 *  else - an owner reads why they cannot leave, with the way out linked.
 *  Deleting asks for the workspace's exact name and lists what goes with
 *  it (member, account and budget counts). */
export default function WorkspaceDangerSection() {
  const { t } = useTranslation('settings')
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { workspace } = useWorkspace()
  const { user } = useAuth()
  const { isOwner } = usePermissions()
  const [transferOpen, setTransferOpen] = useState(false)
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const workspaceId = workspace?.id

  // The picker and the can-anyone-else-take-over check read the same cache
  // entry the Members section uses, so the two sections never disagree.
  const { data: members } = useQuery({
    queryKey: wsKey(workspaceId, ['workspace-members']),
    queryFn: () => workspaceMembersApi.list(workspaceId!),
    enabled: !!workspaceId,
  })
  const hasOtherMembers = !!members?.some((m) => m.user_id !== user?.id && m.role !== 'owner')

  // Leaving drops the whole workspace-scoped cache (the server has already
  // moved the current workspace), then the app lands on the dashboard: the
  // page being left belonged to the workspace just left. Nothing to correct
  // in the confirm, so it closes on a failure too.
  const leaveMutation = useMutation({
    mutationFn: () => workspaceMembersApi.leave(workspaceId!),
    onSuccess: () => {
      queryClient.removeQueries({
        predicate: (query) => !userScopedQueryKeys.has(query.queryKey[0] as string),
      })
      localStorage.removeItem('owlgarth_selected_account')
      toast.success(t('workspaceSettings.leaveSuccess', { name: workspace?.name }))
      navigate('/', { replace: true })
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, t('workspaceSettings.leaveFailed')))
      setLeaveConfirmOpen(false)
    },
  })

  if (!workspace) return null

  return (
    <div className="space-y-6">
      {isOwner && hasOtherMembers && (
        <ActionRow
          label={t('workspaceSettings.transferOwnership')}
          button={
            <button type="button" onClick={() => setTransferOpen(true)} className={secondaryButtonClass}>
              {t('workspaceSettings.transferOwnership')}
            </button>
          }
        />
      )}

      {isOwner ? (
        <div className="rounded-sm border border-border bg-surface-hover p-4">
          <p className="text-sm text-text-muted">{t('workspaceSettings.ownerLeaveNote')}</p>
          {hasOtherMembers && (
            <button
              type="button"
              onClick={() => setTransferOpen(true)}
              className="mt-2 text-sm font-medium text-primary hover:text-primary-hover transition-colors"
            >
              {t('workspaceSettings.transferOwnership')}
            </button>
          )}
        </div>
      ) : (
        <ActionRow
          label={t('workspaceSettings.leave')}
          button={
            <button type="button" onClick={() => setLeaveConfirmOpen(true)} className={secondaryButtonClass}>
              {t('workspaceSettings.leave')}
            </button>
          }
        />
      )}

      {isOwner && (
        <div className="border-t border-border pt-6">
          <ActionRow
            label={t('workspaceSettings.deleteWorkspace')}
            button={
              <button type="button" onClick={() => setDeleteOpen(true)} className={dangerButtonClass}>
                <TriangleAlert size={14} aria-hidden="true" />
                {t('workspaceSettings.deleteWorkspace')}
              </button>
            }
          />
        </div>
      )}

      {/* Mount-per-use dialogs: the conditional render IS the open/close, so
          every open seeds fresh state (empty picker, empty typed name). */}
      {transferOpen && workspaceId && (
        <TransferOwnershipModal
          workspaceId={workspaceId}
          workspaceName={workspace.name}
          members={members ?? []}
          onClose={() => setTransferOpen(false)}
        />
      )}

      <ConfirmDialog
        isOpen={leaveConfirmOpen}
        title={t('workspaceSettings.leaveTitle')}
        message={t('workspaceSettings.leaveBody', { name: workspace.name })}
        confirmLabel={t('workspaceSettings.leaveConfirm')}
        isPending={leaveMutation.isPending}
        onConfirm={() => leaveMutation.mutate()}
        onCancel={() => setLeaveConfirmOpen(false)}
      />

      {deleteOpen && (
        <DeleteWorkspaceDialog
          workspaceId={workspace.id}
          workspaceName={workspace.name}
          onClose={() => setDeleteOpen(false)}
        />
      )}
    </div>
  )
}

interface TransferOwnershipModalProps {
  workspaceId: number
  workspaceName: string
  members: WorkspaceMember[]
  onClose: () => void
}

/** Hand the workspace to one of its other members; the current owner
 *  becomes an admin (that is what unlocks leaving later). Stays open on a
 *  failed transfer so the pick can be corrected. */
function TransferOwnershipModal({ workspaceId, workspaceName, members, onClose }: TransferOwnershipModalProps) {
  const { t } = useTranslation('settings')
  const queryClient = useQueryClient()
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null)

  const transferMutation = useMutation({
    mutationFn: (memberUserId: number) => workspaceMembersApi.transferOwnership(workspaceId, memberUserId),
    onSuccess: () => {
      // Two memberships changed roles and the workspace changed owner, so
      // the member list, the current workspace (its role badge) and the
      // workspace list (each entry's role) all refetch.
      queryClient.invalidateQueries({ queryKey: wsKey(workspaceId, ['workspace-members']) })
      queryClient.invalidateQueries({ queryKey: ['workspace-current'] })
      queryClient.invalidateQueries({ queryKey: ['workspaces'] })
      toast.success(t('workspaceSettings.transferSuccess'))
      onClose()
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('workspaceSettings.transferFailed'))),
  })

  const options = members.map((m) => ({
    value: m.user_id,
    label: m.full_name || m.email,
    secondary: t(`roles.${m.role}`, { ns: 'members', defaultValue: m.role }),
  }))

  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      className="p-6"
      title={t('workspaceSettings.transferTitle')}
      footer={
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className={secondaryButtonClass} disabled={transferMutation.isPending}>
            {t('workspaceSettings.cancel')}
          </button>
          <button
            type="button"
            onClick={() => selectedUserId !== null && transferMutation.mutate(selectedUserId)}
            disabled={selectedUserId === null || transferMutation.isPending}
            className={primaryButtonClass}
          >
            {transferMutation.isPending ? t('workspaceSettings.transferSubmitting') : t('workspaceSettings.transferConfirm')}
          </button>
        </div>
      }
    >
      <p className="text-text-muted mb-4">
        {t('workspaceSettings.transferBody', { name: workspaceName })}
      </p>
      <div className="mb-6">
        <label className={labelClass}>{t('workspaceSettings.transferMemberLabel')}</label>
        <Select<number>
          value={selectedUserId}
          onChange={setSelectedUserId}
          options={options}
          placeholder={t('workspaceSettings.transferMemberPlaceholder')}
          aria-label={t('workspaceSettings.transferMemberAria')}
          className="w-full"
        />
      </div>
    </Modal>
  )
}

interface DeleteWorkspaceDialogProps {
  workspaceId: number
  workspaceName: string
  onClose: () => void
}

/** Type-the-name delete confirmation. The record counts come from the same
 *  summary entry the overview reads; while they load the list shows the
 *  static body alone. The confirm stays disabled until the typed name
 *  matches exactly. */
function DeleteWorkspaceDialog({ workspaceId, workspaceName, onClose }: DeleteWorkspaceDialogProps) {
  const { t } = useTranslation('settings')
  const { deleteWorkspace } = useWorkspace()
  const [typedName, setTypedName] = useState('')
  const [isDeleting, setIsDeleting] = useState(false)
  // Shared cache entry with the overview; a failure just hides the figures.
  const { data: summary } = useQuery({
    queryKey: wsKey(workspaceId, ['workspaces', 'current-summary']),
    queryFn: workspacesApi.currentSummary,
  })

  const canConfirm = typedName === workspaceName

  const handleDelete = async () => {
    if (!canConfirm) return
    setIsDeleting(true)
    try {
      // The context's delete clears the workspace cache and lands the app
      // somewhere that still exists; this dialog unmounts with the page.
      await deleteWorkspace(workspaceId)
      toast.success(t('workspaceSettings.deleted', { name: workspaceName }))
    } catch (error) {
      toast.error(getApiErrorMessage(error, t('workspaceSettings.deleteFailed')))
    } finally {
      setIsDeleting(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      className="p-6"
      title={t('workspaceSettings.deleteConfirmTitle', { name: workspaceName })}
      footer={
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className={secondaryButtonClass} disabled={isDeleting}>
            {t('workspaceSettings.cancel')}
          </button>
          <button type="button" onClick={handleDelete} disabled={!canConfirm || isDeleting} className={dangerButtonClass}>
            {isDeleting ? t('workspaceSettings.deleting') : t('workspaceSettings.confirmDelete')}
          </button>
        </div>
      }
    >
      <p className="text-sm text-text-muted mb-4">{t('workspaceSettings.deleteConfirmBody')}</p>

      <div className="bg-negative-bg border border-negative/30 rounded-sm p-4 mb-4">
        <p className="text-sm text-negative-text font-medium">{t('workspaceSettings.deleteWillRemove')}</p>
        {summary && (
          <ul className="mt-2 space-y-1 text-sm text-negative-text">
            <li>{t('workspaceSettings.deleteMembersCount', { count: summary.member_count })}</li>
            <li>{t('workspaceSettings.deleteAccountsCount', { count: summary.account_count })}</li>
            <li>{t('workspaceSettings.deleteBudgetsCount', { count: summary.budget_count })}</li>
          </ul>
        )}
      </div>

      <div className="mb-6">
        <label htmlFor="workspace-delete-name" className={labelClass}>
          {t('workspaceSettings.deleteInputLabel', { name: workspaceName })}
        </label>
        <input
          type="text"
          id="workspace-delete-name"
          value={typedName}
          onChange={(e) => setTypedName(e.target.value)}
          autoComplete="off"
          autoFocus
          className={`${inputClass} w-full`}
          placeholder={t('workspaceSettings.deleteInputPlaceholder')}
        />
      </div>
    </Modal>
  )
}
