import { useId, useState } from 'react'
import { Navigate, useMatch, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { accountsApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { usePermissions } from '../hooks/usePermissions'
import { useAccountForm } from '../hooks/useAccountForm'
import FormPage from '../components/layout/FormPage'
import AccountFormFields from '../components/accounts/AccountFormFields'
import NotFoundState from '../components/common/NotFoundState'
import ConfirmDialog from '../components/common/ConfirmDialog'
import { primaryButtonClass, secondaryButtonClass } from '../components/common/formStyles'

/** Full-page host of the account form below 1024px: create at
 *  /accounts/new, edit at /accounts/:id/edit (at 1024px and up the
 *  accounts list hosts the same form in its side panel instead). Owns the
 *  edit seed and holds the form until it resolves, the title by mode, the
 *  sticky footer, the unsaved-changes confirm on close, and the not-found
 *  state for an account that is not in this workspace. */
export default function AccountFormPage() {
  const { t } = useTranslation('accounts')
  // The shared unsaved-changes strings live in the transactions namespace
  // (every form's shared home); aliased-t calls are hoisted per the lint
  // rule.
  const { t: tTx } = useTranslation('transactions')
  const navigate = useNavigate()
  const { workspace, isLoading: workspaceLoading } = useWorkspace()
  const { canManageAccounts } = usePermissions()

  // The mode comes from the matched route patterns rather than the route
  // params: the edit pattern also matches /accounts/new's shape in older
  // link histories, and "new" is no id. The create pattern is tested
  // first.
  const isNew = useMatch('/accounts/new') !== null
  const editMatch = useMatch('/accounts/:id/edit')
  const mode: 'create' | 'edit' = isNew || editMatch === null ? 'create' : 'edit'

  // Same id discipline as the account page: garbage reads as unset and
  // lands on the not-found state, never on a page that queries id NaN.
  const accountId = mode === 'edit' && editMatch !== null ? Number(editMatch.params.id) : NaN
  const validId = Number.isInteger(accountId) && accountId > 0

  // Edit seed - the same ['accounts', 'detail', id] cache entry the
  // account page reads, so every ['accounts'] invalidation refetches it.
  const accountQuery = useQuery({
    queryKey: wsKey(workspace?.id, ['accounts', 'detail', accountId]),
    queryFn: () => accountsApi.get(accountId),
    enabled: mode === 'edit' && validId,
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
  // through it, because the FormPage footer slot renders outside the form
  // element that wraps the fields.
  const formId = useId()

  // Members who cannot manage accounts never see this form (both entries
  // are manage-gated at the hosts). Held through the workspace-loading
  // window so a legitimate member is not bounced by an unresolved role.
  if (!workspaceLoading && (!workspace || !canManageAccounts)) {
    return <Navigate to="/accounts" replace />
  }

  // Back navigation. React Router's history state carries the stack index
  // (idx); idx > 0 means an in-app entry exists to go back to. A direct
  // load or refresh of either form route sits at idx 0 - falling back to
  // the accounts list keeps Back-like closes working from a deep link.
  const navigateBack = () => {
    if (window.history.state?.idx > 0) navigate(-1)
    else navigate('/accounts', { replace: true })
  }

  // An account this page cannot show says so instead of redirecting
  // without a word, once the workspace and the role are known (until then
  // the hold below shows, and a member without the manage role is
  // redirected above). A garbage id sends no request; a deleted or
  // foreign id ends in the detail read's error. No fields, nothing
  // editable, and the link goes to the list.
  if (!workspaceLoading && mode === 'edit' && (!validId || accountQuery.isError)) {
    return (
      <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
        <FormPage title={t('form.titleEdit')} onClose={navigateBack}>
          <NotFoundState linkTo="/accounts" linkLabel={t('accountPage.backToAccounts')} />
        </FormPage>
      </div>
    )
  }

  const handleClose = () => {
    if (form.isDirty) setConfirmOpen(true)
    else navigateBack()
  }

  // The hook toasts the outcome (a validation failure toasts its message
  // instead); the page only leaves on success.
  const handleSave = async () => {
    const { ok } = await form.submit()
    if (ok) navigateBack()
  }

  // Hold, never flash: the form has no correct empty state to show while
  // the account loads.
  if (!seedKnown) {
    return (
      <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
        <FormPage title={t('form.titleEdit')} onClose={navigateBack}>
          <div className="space-y-3 pt-2" aria-hidden="true">
            <div className="h-8 bg-surface-muted rounded-sm animate-pulse" />
            <div className="h-20 bg-surface-muted rounded-sm animate-pulse" />
          </div>
        </FormPage>
      </div>
    )
  }

  const title = form.isEdit ? t('form.titleEdit') : t('form.titleCreate')
  const cancelLabel = t('formActions.cancel')
  const saveLabel = form.isSaving ? t('formActions.saving') : form.isEdit ? t('formActions.save') : t('formActions.create')
  // Hoisted: an aliased-t call must not render inline.
  const unsavedTitle = tTx('unsavedChanges.title')
  const unsavedMessage = tTx('unsavedChanges.message')
  const unsavedDiscard = tTx('unsavedChanges.discard')
  const cancelButton = `${secondaryButtonClass} max-sm:hidden`
  const saveButton = `${primaryButtonClass} max-sm:w-full`

  return (
    <>
      <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
        <FormPage
          title={title}
          onClose={handleClose}
          footer={
            // Phones carry the primary alone (the back arrow is the leave
            // path, routed through the unsaved-changes confirm); from
            // 640px Cancel precedes it, right-aligned.
            <div className="flex justify-end gap-2">
              <button type="button" onClick={handleClose} disabled={form.isSaving} className={cancelButton}>
                {cancelLabel}
              </button>
              <button type="submit" form={formId} disabled={form.isSaving} className={saveButton}>
                {saveLabel}
              </button>
            </div>
          }
        >
          {/* Keyed on the hook's session key: a new session remounts the
              fields, resetting their local display state and re-firing the
              name autofocus. */}
          <AccountFormFields key={form.sessionKey} form={form} formId={formId} onSubmit={handleSave} />
        </FormPage>
      </div>

      <ConfirmDialog
        isOpen={confirmOpen}
        title={unsavedTitle}
        message={unsavedMessage}
        confirmLabel={unsavedDiscard}
        destructive
        onConfirm={() => {
          setConfirmOpen(false)
          navigateBack()
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  )
}
