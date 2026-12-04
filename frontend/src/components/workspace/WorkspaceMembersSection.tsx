import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import {
  KeyRound,
  UserPlus,
  Star,
  Shield,
  ShieldOff,
  User,
  Eye,
  Pencil,
  Trash2,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { workspaceMembersApi } from '../../api/client'
import { useAuth } from '../../contexts/AuthContext'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { usePermissions } from '../../hooks/usePermissions'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import Skeleton from '../common/Skeleton'
import EmptyState from '../common/EmptyState'
import ActionSheet from '../common/ActionSheet'
import ConfirmDialog from '../common/ConfirmDialog'
import Modal from '../common/Modal'
import Select from '../common/Select'
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../common/formStyles'
import { getApiErrorMessage } from '../../utils/errors'
import { tappableProps } from '../../utils/tappable'
import type { WorkspaceMember, AddMemberRequest } from '../../types'

/** The workspace page's Members section: the member list with its actions
 *  (change role, send a password reset link, disable 2FA, remove) plus the
 *  add-member form, which invites by email - the person sets their own
 *  password through the link, nobody types one for them. Permissions come
 *  from usePermissions inside this section; the list query shares the
 *  workspace-wide cache entry. */
export default function WorkspaceMembersSection() {
  const { t } = useTranslation('members')
  const [isAddModalOpen, setIsAddModalOpen] = useState(false)
  const [editingMember, setEditingMember] = useState<WorkspaceMember | null>(null)
  const [removingMember, setRemovingMember] = useState<WorkspaceMember | null>(null)
  const [resetPasswordMember, setResetPasswordMember] = useState<WorkspaceMember | null>(null)
  const [resetting2FA, setResetting2FA] = useState<WorkspaceMember | null>(null)
  // Mobile card list: tapping a card opens an action sheet with its actions.
  const [actionMember, setActionMember] = useState<WorkspaceMember | null>(null)
  const { isMobile } = useBreakpoint()
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const { workspace } = useWorkspace()
  const workspaceId = workspace?.id

  // Get workspace members (the same cache entry the workspace context reads)
  const { data: members, isLoading: membersLoading, error } = useQuery({
    queryKey: ['workspace-members', workspaceId],
    queryFn: () => workspaceMembersApi.list(workspaceId!),
    enabled: !!workspaceId,
  })

  const { canManageMembers, canResetPasswordFor, canEditMember } = usePermissions()

  // Resetting a member's 2FA follows the same permission rules as resetting
  // their password (docs/users-and-roles.md, 2FA Reset: same hierarchy, no
  // self, no owner). Role-based only: the members API returns WorkspaceMember
  // with no 2FA-enabled flag, so "member has 2FA enabled" cannot gate the
  // action client-side; the backend enforces it.
  const canReset2FAFor = canResetPasswordFor

  const addMutation = useMutation({
    mutationFn: (data: AddMemberRequest) => workspaceMembersApi.add(workspaceId!, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['workspace-members'] })
      // The address may belong to an existing account or a brand-new one,
      // and the backend answers the same either way - the invite is out.
      toast.success(t('toasts.invitationSent'))
      setIsAddModalOpen(false)
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('toasts.addFailed'))),
  })

  const updateRoleMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: number; role: string }) =>
      workspaceMembersApi.updateRole(workspaceId!, userId, role),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['workspace-members'] })
      toast.success(t('toasts.roleUpdated'))
      setEditingMember(null)
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('toasts.roleUpdateFailed'))),
  })

  const removeMutation = useMutation({
    mutationFn: (userId: number) => workspaceMembersApi.remove(workspaceId!, userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['workspace-members'] })
      toast.success(t('toasts.memberRemoved'))
      setRemovingMember(null)
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, t('toasts.removeFailed')))
      setRemovingMember(null)
    },
  })

  const resetPasswordMutation = useMutation({
    mutationFn: (userId: number) => workspaceMembersApi.resetPassword(workspaceId!, userId),
    onSuccess: (_data, userId) => {
      // The emailed link leads to the standard forgot-password flow, so the
      // member sets their own new password; nothing to communicate here.
      const member = members?.find((m) => m.user_id === userId)
      toast.success(t('toasts.passwordResetLinkSent', { email: member?.email ?? '' }))
      setResetPasswordMember(null)
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('toasts.passwordResetFailed'))),
  })

  const reset2FAMutation = useMutation({
    mutationFn: (userId: number) => workspaceMembersApi.reset2FA(workspaceId!, userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['workspace-members'] })
      toast.success(t('toasts.twoFactorReset'))
      setResetting2FA(null)
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, t('toasts.twoFactorResetFailed')))
      setResetting2FA(null)
    },
  })

  if (membersLoading) {
    return <MembersSkeleton />
  }
  if (error) return <div className="text-negative p-4">{t('page.loadError')}</div>

  return (
    <div>
      <div className="flex items-center justify-end gap-4 mb-4">
        {/* Labelled at every width: an icon-only button has no accessible name
            on its own, and the label fits beside the icon down to 320px. */}
        {canManageMembers && (
          <button
            type="button"
            onClick={() => setIsAddModalOpen(true)}
            className={`flex items-center gap-2 ${primaryButtonClass}`}
          >
            <UserPlus size={14} />
            <span>{t('page.addMember')}</span>
          </button>
        )}
      </div>

      {members && members.length === 0 ? (
        <EmptyState
          message={t('page.empty')}
        />
      ) : isMobile ? (
        /* Mobile: card list, tap → action sheet - the 4-column table can't fit 375px. */
        <div className="bg-surface rounded-sm border border-border divide-y divide-border">
          {members?.map((member) => {
            const tappable = canEditMember(member) || canResetPasswordFor(member)
            return (
              <MemberCard
                key={member.id}
                member={member}
                isCurrentUser={member.user_id === user?.id}
                tappable={tappable}
                onTap={() => setActionMember(member)}
              />
            )
          })}
        </div>
      ) : (
        <div className="bg-surface rounded-sm overflow-hidden border border-border">
          <table className="min-w-full">
            <thead className="bg-surface-hover">
              <tr>
                <th className="px-6 py-3 text-left font-mono text-[9px] uppercase tracking-widest text-text-muted">
                  {t('table.user')}
                </th>
                <th className="px-6 py-3 text-left font-mono text-[9px] uppercase tracking-widest text-text-muted">
                  {t('table.role')}
                </th>
                <th className="px-6 py-3 text-left font-mono text-[9px] uppercase tracking-widest text-text-muted">
                  {t('table.status')}
                </th>
                {canManageMembers && (
                  <th className="px-6 py-3 text-right font-mono text-[9px] uppercase tracking-widest text-text-muted">
                    {t('table.actions')}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {members?.map((member) => (
                <MemberRow
                  key={member.id}
                  member={member}
                  isCurrentUser={member.user_id === user?.id}
                  canResetPassword={canResetPasswordFor(member)}
                  onEditRole={() => setEditingMember(member)}
                  onRemove={() => setRemovingMember(member)}
                  onResetPassword={() => setResetPasswordMember(member)}
                  onReset2FA={() => setResetting2FA(member)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Mobile member actions */}
      <ActionSheet
        open={!!actionMember}
        onClose={() => setActionMember(null)}
        title={actionMember?.full_name || actionMember?.email}
        actions={
          actionMember
            ? [
                ...(canEditMember(actionMember)
                  ? [{ label: t('sheet.editRole'), icon: Pencil, onSelect: () => setEditingMember(actionMember) }]
                  : []),
                ...(canResetPasswordFor(actionMember)
                  ? [{ label: t('sheet.resetPassword'), icon: KeyRound, onSelect: () => setResetPasswordMember(actionMember) }]
                  : []),
                ...(canReset2FAFor(actionMember)
                  ? [{ label: t('sheet.reset2fa'), icon: ShieldOff, onSelect: () => setResetting2FA(actionMember) }]
                  : []),
                ...(canEditMember(actionMember)
                  ? [{ label: t('sheet.removeFromWorkspace'), icon: Trash2, destructive: true, onSelect: () => setRemovingMember(actionMember) }]
                  : []),
              ]
            : []
        }
      />

      {/* AddMemberModal */}
      {isAddModalOpen && (
        <AddMemberModal
          onClose={() => setIsAddModalOpen(false)}
          onSubmit={(data) => addMutation.mutate(data)}
          isSubmitting={addMutation.isPending}
        />
      )}

      {/* EditRoleModal */}
      {editingMember && (
        <EditRoleModal
          member={editingMember}
          onClose={() => setEditingMember(null)}
          onSubmit={(role) => updateRoleMutation.mutate({ userId: editingMember.user_id, role })}
          isSubmitting={updateRoleMutation.isPending}
        />
      )}

      {/* Remove Confirmation */}
      <ConfirmDialog
        isOpen={!!removingMember}
        title={t('removeConfirm.title')}
        message={removingMember ? t('removeConfirm.message', { email: removingMember.email }) : ''}
        isPending={removeMutation.isPending}
        onConfirm={() => removingMember && removeMutation.mutate(removingMember.user_id)}
        onCancel={() => setRemovingMember(null)}
      />

      {/* Reset-link confirmation: the admin never sets a password, the
          emailed link does. Nothing to correct, so it closes on both
          outcomes (ConfirmDialog funnels through the shared close). */}
      <ConfirmDialog
        isOpen={!!resetPasswordMember}
        title={t('resetLinkConfirm.title')}
        message={
          resetPasswordMember
            ? t('resetLinkConfirm.message', { name: resetPasswordMember.full_name || resetPasswordMember.email })
            : ''
        }
        confirmLabel={t('resetLinkConfirm.confirm')}
        destructive={false}
        isPending={resetPasswordMutation.isPending}
        onConfirm={() => resetPasswordMember && resetPasswordMutation.mutate(resetPasswordMember.user_id)}
        onCancel={() => setResetPasswordMember(null)}
      />

      {/* Reset-2FA ConfirmDialog */}
      <ConfirmDialog
        isOpen={!!resetting2FA}
        title={t('reset2faConfirm.title')}
        message={resetting2FA ? t('reset2faConfirm.message', { name: resetting2FA.full_name || resetting2FA.email }) : ''}
        confirmLabel={t('reset2faConfirm.confirm')}
        isPending={reset2FAMutation.isPending}
        onConfirm={() => resetting2FA && reset2FAMutation.mutate(resetting2FA.user_id)}
        onCancel={() => setResetting2FA(null)}
      />
    </div>
  )
}

function MembersSkeleton() {
  return (
    <div className="bg-surface rounded-sm overflow-hidden border border-border">
      <div className="bg-surface-hover px-6 py-3">
        <div className="grid grid-cols-4 gap-4">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-3 w-12" />
          <Skeleton className="h-3 w-14" />
          <Skeleton className="h-3 w-14 ml-auto" />
        </div>
      </div>
      <div className="divide-y divide-border">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="px-6 py-4 grid grid-cols-4 gap-4 items-center">
            <div className="flex items-center gap-4">
              <Skeleton className="h-10 w-10 shrink-0" />
              <div className="space-y-1.5">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-3 w-44" />
              </div>
            </div>
            <Skeleton className="h-5 w-20" />
            <Skeleton className="h-5 w-16" />
            <div className="flex justify-end gap-2">
              <Skeleton className="h-5 w-5" />
              <Skeleton className="h-5 w-5" />
              <Skeleton className="h-5 w-5" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function getRoleIcon(role: string) {
  switch (role) {
    case 'owner':
      return <Star size={12} className="text-warning" />
    case 'admin':
      return <Shield size={12} className="text-text" />
    case 'member':
      return <User size={12} className="text-text" />
    case 'viewer':
      return <Eye size={12} className="text-text-muted" />
    default:
      return <User size={12} className="text-text-muted" />
  }
}

function getRoleBadgeColor(role: string) {
  switch (role) {
    case 'owner':
      return 'bg-warning-bg text-warning-text'
    case 'admin':
      return 'bg-surface-hover text-text'
    case 'member':
      return 'bg-surface-hover text-text'
    case 'viewer':
      return 'bg-surface-hover text-text-muted'
    default:
      return 'bg-surface-hover text-text-muted'
  }
}

interface MemberCardProps {
  member: WorkspaceMember
  isCurrentUser: boolean
  /** Whether tapping opens the action sheet (any permitted action exists). */
  tappable: boolean
  onTap: () => void
}

/** Mobile list row (S5) - same identity/badges as the table, stacked. */
function MemberCard({ member, isCurrentUser, tappable, onTap }: MemberCardProps) {
  const { t } = useTranslation('members')
  return (
    <div
      {...(tappable ? tappableProps(onTap) : {})}
      className={`flex items-center gap-3 px-4 py-3 ${
        tappable ? 'active:bg-surface-hover transition-colors cursor-pointer' : ''
      }`}
    >
      <div className="shrink-0 h-10 w-10 bg-surface-muted rounded-sm flex items-center justify-center">
        <span className="text-text-muted font-medium">{member.email?.[0]?.toUpperCase() ?? '?'}</span>
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-text flex items-center gap-2">
          <span className="truncate">{member.full_name || member.email}</span>
          {isCurrentUser && (
            <span className="font-mono text-[10px] font-bold uppercase tracking-wider bg-surface-hover text-text px-2 py-0.5 rounded-sm border border-border shrink-0">
              {t('badges.you')}
            </span>
          )}
        </div>
        <div className="mt-1 flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-sm border border-border font-mono text-[10px] font-bold uppercase tracking-wider ${getRoleBadgeColor(member.role)}`}
          >
            {getRoleIcon(member.role)}
            {t(`roles.${member.role}`, { defaultValue: member.role })}
          </span>
          <span
            className={`inline-flex px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider rounded-sm border ${
              member.is_active
                ? 'bg-positive-bg text-positive-text border-positive/30'
                : 'bg-negative-bg text-negative border-negative/30'
            }`}
          >
            {member.is_active ? t('badges.active') : t('badges.inactive')}
          </span>
        </div>
      </div>
    </div>
  )
}

interface MemberRowProps {
  member: WorkspaceMember
  isCurrentUser: boolean
  canResetPassword: boolean
  onEditRole: () => void
  onRemove: () => void
  onResetPassword: () => void
  onReset2FA: () => void
}

function MemberRow({ member, isCurrentUser, canResetPassword, onEditRole, onRemove, onResetPassword, onReset2FA }: MemberRowProps) {
  const { t } = useTranslation('members')
  const { canManageMembers, canEditMember } = usePermissions()
  const canEditThisMember = canEditMember(member)
  // Same derivation as the page-level canReset2FAFor, mirroring
  // canResetPasswordFor in hooks/usePermissions.ts: role-based only,
  // because WorkspaceMember carries no 2FA-enabled flag.
  const canReset2FAFor = canEditMember
  const canReset2FA = canReset2FAFor(member)
  const showActions = canEditThisMember || canResetPassword || canReset2FA

  return (
    <tr className={isCurrentUser ? 'bg-surface-hover/50' : ''}>
      <td className="px-6 py-4 whitespace-nowrap">
        <div className="flex items-center">
          <div className="shrink-0 h-10 w-10 bg-surface-muted rounded-sm flex items-center justify-center">
            <span className="text-text-muted font-medium">
              {member.email?.[0]?.toUpperCase() ?? '?'}
            </span>
          </div>
          <div className="ml-4">
            <div className="text-sm font-medium text-text flex items-center gap-2">
              {member.full_name || member.email}
              {isCurrentUser && (
                <span className="font-mono text-[10px] font-bold uppercase tracking-wider bg-surface-hover text-text px-2 py-0.5 rounded-sm border border-border">{t('badges.you')}</span>
              )}
            </div>
            {member.full_name && (
              <div className="text-sm text-text-muted">{member.email}</div>
            )}
          </div>
        </div>
      </td>
      <td className="px-6 py-4 whitespace-nowrap">
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm border border-border font-mono text-[10px] font-bold uppercase tracking-wider ${getRoleBadgeColor(member.role)}`}>
          {getRoleIcon(member.role)}
          {t(`roles.${member.role}`, { defaultValue: member.role })}
        </span>
      </td>
      <td className="px-6 py-4 whitespace-nowrap">
        <span className={`inline-flex px-2 py-1 font-mono text-[10px] font-bold uppercase tracking-wider rounded-sm border ${
          member.is_active ? 'bg-positive-bg text-positive-text border-positive/30' : 'bg-negative-bg text-negative border-negative/30'
        }`}>
          {member.is_active ? t('badges.active') : t('badges.inactive')}
        </span>
      </td>
      {canManageMembers && (
        <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
          {showActions && (
            <div className="flex justify-end gap-2">
              {canEditThisMember && (
                <button
                  type="button"
                  onClick={onEditRole}
                  className="p-1.5 text-text-muted hover:text-text transition-colors"
                  title={t('row.editRole')}
                >
                  <Pencil size={14} />
                </button>
              )}
              {canResetPassword && (
                <button
                  type="button"
                  onClick={onResetPassword}
                  className="p-1.5 text-text-muted hover:text-text transition-colors"
                  title={t('row.resetPassword')}
                >
                  <KeyRound size={14} />
                </button>
              )}
              {canReset2FA && (
                <button
                  type="button"
                  onClick={onReset2FA}
                  className="p-1.5 text-text-muted hover:text-text transition-colors"
                  title={t('row.reset2fa')}
                >
                  <ShieldOff size={14} />
                </button>
              )}
              {canEditThisMember && (
                <button
                  type="button"
                  onClick={onRemove}
                  className="p-1.5 text-text-muted hover:text-negative transition-colors"
                  title={t('row.remove')}
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          )}
        </td>
      )}
    </tr>
  )
}

interface AddMemberModalProps {
  onClose: () => void
  onSubmit: (data: AddMemberRequest) => void
  isSubmitting: boolean
}

/** Email + role only: the invitation email carries the link through which
 *  the person sets their own password (and name), so there is nothing here
 *  to type for them. */
function AddMemberModal({ onClose, onSubmit, isSubmitting }: AddMemberModalProps) {
  const { t } = useTranslation('members')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'admin' | 'member' | 'viewer'>('member')

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    onSubmit({ email, role })
  }

  return (
    <Modal open={true} onClose={onClose} size="md" className="p-6" title={t('addModal.title')}>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className={labelClass}>
              {t('addModal.emailLabel')}
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={inputClass}
              placeholder={t('addModal.emailPlaceholder')}
            />
            <p className="text-xs text-text-muted mt-1">
              {t('addModal.inviteHelper')}
            </p>
          </div>

          <div>
            <label className={labelClass}>
              {t('addModal.roleLabel')}
            </label>
            <Select
              value={role}
              onChange={(v) => setRole(v)}
              options={[
                { value: 'viewer', label: t('addModal.roleViewer') },
                { value: 'member', label: t('addModal.roleMember') },
                { value: 'admin', label: t('addModal.roleAdmin') },
              ]}
              aria-label={t('addModal.roleAria')}
              className="w-full"
            />
          </div>

          <div className="flex gap-3 pt-4">
            <button
              type="button"
              onClick={onClose}
              className={`flex-1 ${secondaryButtonClass}`}
              disabled={isSubmitting}
            >
              {t('addModal.cancel')}
            </button>
            <button
              type="submit"
              className={`flex-1 ${primaryButtonClass}`}
              disabled={isSubmitting}
            >
              {isSubmitting ? t('addModal.submitting') : t('addModal.submit')}
            </button>
          </div>
        </form>
    </Modal>
  )
}

interface EditRoleModalProps {
  member: WorkspaceMember
  onClose: () => void
  onSubmit: (role: string) => void
  isSubmitting: boolean
}

function EditRoleModal({ member, onClose, onSubmit, isSubmitting }: EditRoleModalProps) {
  const { t } = useTranslation('members')
  const [role, setRole] = useState(member.role)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    onSubmit(role)
  }

  return (
    <Modal open={true} onClose={onClose} size="md" className="p-6" title={t('editRoleModal.title')}>
        <p className="text-text-muted mb-4">
          {t('editRoleModal.updateFor')}{' '}
          <strong className="text-text">{member.full_name || member.email}</strong>
        </p>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className={labelClass}>
              {t('editRoleModal.roleLabel')}
            </label>
            <Select
              value={role}
              onChange={(v) => setRole(v)}
              options={[
                { value: 'viewer', label: t('addModal.roleViewer') },
                { value: 'member', label: t('addModal.roleMember') },
                { value: 'admin', label: t('addModal.roleAdmin') },
              ]}
              aria-label={t('editRoleModal.roleAria')}
              className="w-full"
            />
          </div>

          <div className="flex gap-3 pt-4">
            <button
              type="button"
              onClick={onClose}
              className={`flex-1 ${secondaryButtonClass}`}
              disabled={isSubmitting}
            >
              {t('editRoleModal.cancel')}
            </button>
            <button
              type="submit"
              className={`flex-1 ${primaryButtonClass}`}
              disabled={isSubmitting || role === member.role}
            >
              {isSubmitting ? t('editRoleModal.submitting') : t('editRoleModal.submit')}
            </button>
          </div>
        </form>
    </Modal>
  )
}
