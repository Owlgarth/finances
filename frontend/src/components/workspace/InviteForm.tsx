import { useId, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { workspaceMembersApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import Modal from '../common/Modal'
import Select from '../common/Select'
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../common/formStyles'
import { getApiErrorMessage } from '../../utils/errors'
import type { AddMemberRequest } from '../../types'

interface InviteFormProps {
  workspaceId: number
  onClose: () => void
}

/** The invite modal: email + role only - the invitation email carries the
 *  link through which the person sets their own password (and name), so
 *  there is nothing here to type for them. An address that already has an
 *  account joins the workspace at once; an unknown one lands in the
 *  workspace page's Invitations section as a pending row. Owns its
 *  mutation; the caller renders it conditionally (mount = open) and closes
 *  it through onClose. */
export default function InviteForm({ workspaceId, onClose }: InviteFormProps) {
  const { t } = useTranslation('members')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'admin' | 'member' | 'viewer'>('member')
  const queryClient = useQueryClient()
  // The form's id: the pinned footer's submit button associates with the form
  // through it, because the footer slot renders outside the form element that
  // wraps the fields. Enter in the email field still submits.
  const formId = useId()

  const addMutation = useMutation({
    mutationFn: (data: AddMemberRequest) => workspaceMembersApi.add(workspaceId, data),
    onSuccess: () => {
      // Both lists refetch: a known address joined the member list at once,
      // an unknown one created a pending invitation.
      queryClient.invalidateQueries({ queryKey: wsKey(workspaceId, ['workspace-members']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspaceId, ['workspace-invitations']) })
      // The backend answers the same either way (anti-enumeration parity),
      // so the invite is out no matter which branch ran.
      toast.success(t('toasts.invitationSent'))
      onClose()
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('toasts.addFailed'))),
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    addMutation.mutate({ email, role })
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      className="p-6"
      title={t('addModal.title')}
      footer={
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className={secondaryButtonClass}
            disabled={addMutation.isPending}
          >
            {t('addModal.cancel')}
          </button>
          <button
            type="submit"
            form={formId}
            className={primaryButtonClass}
            disabled={addMutation.isPending}
          >
            {addMutation.isPending ? t('addModal.submitting') : t('addModal.submit')}
          </button>
        </div>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className={labelClass}>
            {t('addModal.emailLabel')} <span className="text-negative">*</span>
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
            {t('addModal.roleLabel')} <span className="text-negative">*</span>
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
      </form>
    </Modal>
  )
}
