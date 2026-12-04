import { useState } from 'react'
import { Trash2, TriangleAlert } from 'lucide-react'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { usePermissions } from '../../hooks/usePermissions'
import { getApiErrorMessage } from '../../utils/errors'
import Modal from '../common/Modal'
import IconColorPicker from '../common/IconColorPicker'
import WorkspaceOverview from '../workspace/WorkspaceOverview'
import CurrenciesSettingsSection from '../currencies/CurrenciesSettingsSection'
import { inputClass, primaryButtonClass } from '../common/formStyles'

interface WorkspaceSettingsPanelProps {
  isOpen: boolean
  onClose: () => void
}

export default function WorkspaceSettingsPanel({ isOpen, onClose }: WorkspaceSettingsPanelProps) {
  const { t } = useTranslation('settings')
  const { workspace, deleteWorkspace, updateWorkspace, userRole } = useWorkspace()
  const { canManageCurrencies } = usePermissions()
  const [newName, setNewName] = useState(workspace?.name || '')
  const [newIcon, setNewIcon] = useState<string | null>(workspace?.icon ?? null)
  const [newColor, setNewColor] = useState<string | null>(workspace?.color ?? null)
  const [isSaving, setIsSaving] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)

  // Sync the editable fields to the server's workspace (render-adjust):
  // tracked against the previous {id, name} pair so the null -> object
  // load, a workspace switch, or a server-side rename re-seeds the drafts
  // - mirroring the old effect's [workspace?.id, workspace?.name] deps.
  // A same-value refetch (new identity, equal name) leaves an in-progress
  // draft untouched, as before.
  const [syncedWorkspace, setSyncedWorkspace] = useState({ id: workspace?.id, name: workspace?.name })
  if (workspace?.id !== syncedWorkspace.id || workspace?.name !== syncedWorkspace.name) {
    setSyncedWorkspace({ id: workspace?.id, name: workspace?.name })
    setNewName(workspace?.name || '')
    setNewIcon(workspace?.icon ?? null)
    setNewColor(workspace?.color ?? null)
  }

  // Close path: every dismissal - Modal scrim/Escape/cancel, save
  // success, delete success - funnels through here so the confirm state
  // resets in the close event, not an effect. All parents close ONLY via
  // the onClose they pass (Sidebar, BottomNav, BudgetsPage, AccountsPage),
  // so no isOpen=false path bypasses this reset.
  const handleClose = () => {
    setShowDeleteConfirm(false)
    onClose()
  }

  const isOwner = userRole === 'owner'
  const canEditName = userRole === 'owner' || userRole === 'admin'
  const canDelete = isOwner

  const handleSave = async () => {
    if (!newName.trim()) return
    // All three fields save together; skip the PUT when none changed. The
    // update wire is assign-when-non-null: null keeps the stored value, so
    // a null pick only ever re-saves the already-null state (the picker
    // offers no unset choice - there is no clear-to-null on the wire).
    const appearanceUnchanged =
      newIcon === (workspace?.icon ?? null) && newColor === (workspace?.color ?? null)
    if (newName === workspace?.name && appearanceUnchanged) return
    setIsSaving(true)
    try {
      await updateWorkspace({ name: newName.trim(), icon: newIcon, color: newColor })
      toast.success(t('workspaceSettings.nameUpdated'))
      handleClose()
    } catch (error) {
      toast.error(getApiErrorMessage(error, t('workspaceSettings.nameUpdateFailed')))
    } finally {
      setIsSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!workspace || !canDelete) return
    const deletedName = workspace.name
    setIsDeleting(true)
    try {
      await deleteWorkspace(workspace.id)
      toast.success(t('workspaceSettings.deleted', { name: deletedName }))
      setShowDeleteConfirm(false)
      handleClose()
    } catch (error) {
      toast.error(getApiErrorMessage(error, t('workspaceSettings.deleteFailed')))
    } finally {
      setIsDeleting(false)
    }
  }

  if (!workspace) return null

  return (
    <Modal open={isOpen} onClose={handleClose} title={t('workspaceSettings.title')} className="p-6 max-h-[85vh] overflow-y-auto">
      <div className="space-y-6">
              {/* Whose settings these are (the workspace's, not the person's)
                  and the overview they open with: role, members, accounts,
                  budgets, each row linking to its page. Links close this
                  sheet - navigating underneath it would leave it floating
                  over the destination page. */}
              <div className="space-y-3">
                <p className="text-sm text-text-muted">
                  {t('workspaceSettings.forEveryone', { name: workspace.name })}
                </p>
                <WorkspaceOverview onNavigate={handleClose} />
              </div>

              <div>
                <label htmlFor="workspace-name" className="block text-sm font-medium text-text mb-1">
                  {t('workspaceSettings.nameLabel')}
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    id="workspace-name"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    disabled={!canEditName}
                    maxLength={100}
                    className={`flex-1 ${inputClass} disabled:cursor-not-allowed`}
                  />
                  {canEditName && (
                    <button
                      onClick={handleSave}
                      disabled={isSaving || !newName.trim() || (newName === workspace?.name && newIcon === (workspace?.icon ?? null) && newColor === (workspace?.color ?? null))}
                      className={primaryButtonClass}
                    >
                      {isSaving ? t('workspaceSettings.saving') : t('workspaceSettings.save')}
                    </button>
                  )}
                </div>
                {!canEditName && (
                  <p className="mt-1 text-xs text-text-muted">{t('workspaceSettings.namePermissionNote')}</p>
                )}
                <div className="mt-3">
                  <IconColorPicker
                    icon={newIcon}
                    color={newColor}
                    name={newName}
                    disabled={!canEditName}
                    onChange={(next) => { setNewIcon(next.icon); setNewColor(next.color) }}
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-text mb-1">{t('workspaceSettings.roleLabel')}</label>
                <div className="px-3 py-2 bg-surface-hover rounded-none">
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-sm text-xs font-medium bg-surface-muted text-text-muted">
                    {/* roles.* lives in the members namespace (owned by the
                        members area); the raw role value is the fallback so an
                        unknown role still renders. Comparisons on userRole stay
                        raw enum values. */}
                    {userRole
                      ? t(`roles.${userRole}`, { ns: 'members', defaultValue: userRole })
                      : t('workspaceSettings.roleUnknown')}
                  </span>
                </div>
              </div>

              {canManageCurrencies && <CurrenciesSettingsSection />}

              {isOwner && (
                <div className="border-t border-border pt-6">
                  <h4 className="text-sm font-medium text-text mb-2">{t('workspaceSettings.dangerZone')}</h4>

                  {!showDeleteConfirm ? (
                    <button
                      onClick={() => setShowDeleteConfirm(true)}
                      className="flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-sm border border-negative/30 text-negative hover:bg-negative-bg transition-colors"
                    >
                      <Trash2 size={14} />
                      {t('workspaceSettings.deleteWorkspace')}
                    </button>
                  ) : (
                    <div className="bg-negative-bg border border-negative/30 rounded-sm p-4">
                      <div className="flex items-start gap-3">
                        <TriangleAlert size={16} className="text-negative shrink-0 mt-0.5" />
                        <div className="flex-1">
                          <p className="text-sm text-negative font-medium">
                            {t('workspaceSettings.deleteConfirmTitle', { name: workspace?.name })}
                          </p>
                          <p className="text-sm text-negative mt-1">
                            {t('workspaceSettings.deleteConfirmBody')}
                          </p>

                          <div className="flex gap-2 mt-3">
                            <button
                              onClick={handleDelete}
                              disabled={isDeleting}
                              className="px-3 py-1.5 border border-negative/30 text-negative text-xs font-medium rounded-sm hover:bg-negative-bg transition-colors disabled:opacity-50"
                            >
                              {isDeleting ? t('workspaceSettings.deleting') : t('workspaceSettings.confirmDelete')}
                            </button>
                            <button
                              onClick={() => setShowDeleteConfirm(false)}
                              disabled={isDeleting}
                              className="px-3 py-1.5 bg-surface border border-border text-text text-xs font-medium rounded-sm hover:bg-surface-hover transition-colors"
                            >
                              {t('workspaceSettings.cancel')}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
      </div>
    </Modal>
  )
}
