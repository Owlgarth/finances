import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { accountsApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useAccountForm } from '../../hooks/useAccountForm'
import DetailPanel from '../layout/DetailPanel'
import ConfirmDialog from '../common/ConfirmDialog'
import AccountFormFields from './AccountFormFields'
import { primaryButtonClass, secondaryButtonClass } from '../common/formStyles'

interface AccountFormPanelProps {
  /** 'edit' on /accounts/:id/edit (accountId is then a valid id), 'create'
   *  on /accounts/new (accountId is null). */
  mode: 'create' | 'edit'
  accountId: number | null
  /** X, Escape and Cancel (after the unsaved-changes confirm) and a saved
   *  form: the host owns the navigation and replaces to the list. */
  onClose: () => void
}

/** In-flow host of the account form in the accounts list's side panel (the
 *  form routes are the open state; the host owns no navigation). It owns
 *  the edit seed and holds the form until it resolves, titles by mode,
 *  pins Cancel and the primary in the panel's footer slot, and guards the
 *  close against unsaved changes. Writers only: the host never mounts it
 *  for a member who cannot manage accounts. */
export default function AccountFormPanel({ mode, accountId, onClose }: AccountFormPanelProps) {
  const { t } = useTranslation('accounts')
  const { workspace } = useWorkspace()
  // The shared unsaved-changes strings live in the transactions namespace
  // (every form's shared home); aliased-t calls are hoisted per the lint
  // rule.
  const { t: tTx } = useTranslation('transactions')

  // Edit seed fetch: the same ['accounts', 'detail', id] cache entry the
  // account page reads, so every ['accounts'] invalidation (a save, an
  // archive, a delete) refetches it. The host reads the same entry's error
  // flag to close an unloadable edit.
  const editId = mode === 'edit' ? accountId : null
  const accountQuery = useQuery({
    queryKey: wsKey(workspace?.id, ['accounts', 'detail', editId]),
    queryFn: () => accountsApi.get(editId!),
    enabled: editId !== null,
  })
  // The gate: the form hook seeds exactly once, with the final source.
  // Create mode is known on the first render.
  const seedKnown = mode === 'create' || accountQuery.isSuccess

  const form = useAccountForm({
    open: seedKnown,
    account: mode === 'edit' ? accountQuery.data ?? null : null,
  })

  const [confirmOpen, setConfirmOpen] = useState(false)
  // The form's id: the footer's submit button associates with the form
  // through it, because the DetailPanel footer slot renders outside the
  // form element that wraps the fields.
  const formId = useId()
  // Escape, X and Cancel over typed text must not lose data - the same
  // unsaved-changes guard the create panels keep.
  const dirtyClose = () => (form.isDirty ? setConfirmOpen(true) : onClose())

  // The hook toasts the outcome (a validation failure toasts its message
  // instead); the panel only leaves on success.
  const handleSave = async () => {
    const { ok } = await form.submit()
    if (ok) onClose()
  }

  // Hoisted: an aliased-t call must not render inline.
  const unsavedTitle = tTx('unsavedChanges.title')
  const unsavedMessage = tTx('unsavedChanges.message')
  const unsavedDiscard = tTx('unsavedChanges.discard')
  const title = form.isEdit ? t('form.titleEdit') : t('form.titleCreate')
  const cancelLabel = t('formActions.cancel')
  const saveLabel = form.isSaving ? t('formActions.saving') : form.isEdit ? t('formActions.save') : t('formActions.create')

  // Hold, never flash: the form has no correct empty state to show while
  // the account loads, and the seed is not final until then.
  if (!seedKnown) {
    return (
      <DetailPanel title={t('form.titleEdit')} onClose={onClose}>
        <div className="space-y-3 pt-2" aria-hidden="true">
          <div className="h-8 bg-surface-muted rounded-sm animate-pulse" />
          <div className="h-20 bg-surface-muted rounded-sm animate-pulse" />
        </div>
      </DetailPanel>
    )
  }

  return (
    <>
      <DetailPanel
        title={title}
        onClose={dirtyClose}
        footer={
          // The actions ride the pinned footer slot - the same placement as
          // every create panel. Enter in any text field submits the form;
          // the footer primary is its submit button, associated through the
          // form id.
          <div className="flex justify-end gap-2">
            <button type="button" onClick={dirtyClose} disabled={form.isSaving} className={secondaryButtonClass}>
              {cancelLabel}
            </button>
            <button type="submit" form={formId} disabled={form.isSaving} className={primaryButtonClass}>
              {saveLabel}
            </button>
          </div>
        }
      >
        {/* Keyed on the hook's session key: a new session remounts the
            fields, resetting their local display state and re-firing the
            name autofocus. */}
        <AccountFormFields key={form.sessionKey} form={form} formId={formId} onSubmit={handleSave} />
      </DetailPanel>
      <ConfirmDialog
        isOpen={confirmOpen}
        title={unsavedTitle}
        message={unsavedMessage}
        confirmLabel={unsavedDiscard}
        destructive
        onConfirm={() => {
          setConfirmOpen(false)
          onClose()
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  )
}
