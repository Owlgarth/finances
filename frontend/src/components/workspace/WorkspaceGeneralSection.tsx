import { useState } from 'react'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { usePermissions } from '../../hooks/usePermissions'
import { getApiErrorMessage } from '../../utils/errors'
import IconColorPicker from '../common/IconColorPicker'
import { inputClass, primaryButtonClass } from '../common/formStyles'

/** The workspace page's General section: the workspace's name, icon and
 *  color. These settings change things for every member, which the page
 *  subtitle already says. Editing needs an owner or admin; everyone else
 *  gets a read-only view with a note saying why. */
export default function WorkspaceGeneralSection() {
  const { t } = useTranslation('settings')
  const { workspace, updateWorkspace } = useWorkspace()
  const { isAdmin, isOwner } = usePermissions()
  const canEditName = isOwner || isAdmin
  const [newName, setNewName] = useState(workspace?.name || '')
  const [newIcon, setNewIcon] = useState<string | null>(workspace?.icon ?? null)
  const [newColor, setNewColor] = useState<string | null>(workspace?.color ?? null)
  const [isSaving, setIsSaving] = useState(false)

  // Sync the editable fields to the server's workspace (render-adjust):
  // tracked against the previous {id, name, icon, color} set so the null ->
  // object load, a workspace switch, a server-side rename, or another
  // member's icon/color change re-seeds the drafts. A same-value refetch
  // (new identity, equal values) leaves an in-progress draft untouched.
  const [syncedWorkspace, setSyncedWorkspace] = useState({
    id: workspace?.id,
    name: workspace?.name,
    icon: workspace?.icon,
    color: workspace?.color,
  })
  if (
    workspace?.id !== syncedWorkspace.id ||
    workspace?.name !== syncedWorkspace.name ||
    workspace?.icon !== syncedWorkspace.icon ||
    workspace?.color !== syncedWorkspace.color
  ) {
    setSyncedWorkspace({
      id: workspace?.id,
      name: workspace?.name,
      icon: workspace?.icon,
      color: workspace?.color,
    })
    setNewName(workspace?.name || '')
    setNewIcon(workspace?.icon ?? null)
    setNewColor(workspace?.color ?? null)
  }

  const handleSave = async () => {
    if (!newName.trim()) return
    // All three fields save together; skip the PUT when none changed. The
    // wire clears on an explicit null and keeps the stored value only for
    // an omitted key, and the payload always sends both appearance keys -
    // so picking None and saving really clears the stored icon/color.
    const appearanceUnchanged =
      newIcon === (workspace?.icon ?? null) && newColor === (workspace?.color ?? null)
    if (newName === workspace?.name && appearanceUnchanged) return
    setIsSaving(true)
    try {
      await updateWorkspace({ name: newName.trim(), icon: newIcon, color: newColor })
      toast.success(t('workspaceSettings.nameUpdated'))
    } catch (error) {
      toast.error(getApiErrorMessage(error, t('workspaceSettings.nameUpdateFailed')))
    } finally {
      setIsSaving(false)
    }
  }

  if (!workspace) return null

  const appearanceUnchanged =
    newIcon === (workspace.icon ?? null) && newColor === (workspace.color ?? null)
  const nothingToSave = newName === workspace.name && appearanceUnchanged

  return (
    <div className="space-y-6">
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
              type="button"
              onClick={handleSave}
              disabled={isSaving || !newName.trim() || nothingToSave}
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
    </div>
  )
}
