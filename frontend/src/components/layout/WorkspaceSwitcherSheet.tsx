import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Check, Loader2, Plus, Settings } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useWorkspaceSwitch } from '../../hooks/useWorkspaceSwitch'
import BottomSheet from '../common/BottomSheet'
import RoleBadge from '../common/RoleBadge'
import WorkspaceMark from '../workspace/WorkspaceMark'
import CreateWorkspaceForm from './CreateWorkspaceForm'

interface WorkspaceSwitcherSheetProps {
  open: boolean
  onClose: () => void
}

// Same row register as the account menu sheet's rows: full-width 44px tap
// rows, press feedback, muted while a switch is in flight.
const switcherRowClass =
  'w-full min-h-[44px] px-4 flex items-center gap-3 text-sm text-left text-text transition-colors active:bg-surface-hover disabled:opacity-50'

/**
 * The phone header's workspace switcher (the second switcher surface beside
 * the account menu's inline region): one row per workspace with its mark,
 * name, role and member count, the current one checked, then the workspace's
 * settings page and the create flow. Opened from the workspace strip in the
 * phone PageHeader; the sheet itself stays mounted so the slide-down exit
 * animation can play.
 */
export default function WorkspaceSwitcherSheet({ open, onClose }: WorkspaceSwitcherSheetProps) {
  const { t } = useTranslation('settings')
  const navigate = useNavigate()
  const { workspace, workspaces } = useWorkspace()
  const { switchingToId, switchTo } = useWorkspaceSwitch()
  // The create modal is mount-per-use: its trigger row closes this sheet
  // first, so the modal is the only overlay layer (one Escape press, one
  // dismissal).
  const [createOpen, setCreateOpen] = useState(false)

  return (
    <>
      <BottomSheet
        open={open}
        onClose={onClose}
        aria-label={t('workspaceSelector.switcherTitle')}
        header={
          <div className="px-4 pt-1 pb-2 text-[11px] font-medium uppercase tracking-wider text-text-muted truncate">
            {t('workspaceSelector.switcherTitle')}
          </div>
        }
      >
        <div className="pb-2">
          {workspaces.map((ws) => (
            <button
              key={ws.id}
              type="button"
              onClick={() => switchTo(ws, onClose)}
              disabled={switchingToId !== null}
              title={ws.name}
              className={switcherRowClass}
            >
              <span className="w-4 shrink-0 flex items-center justify-center">
                {ws.id === workspace?.id ? (
                  <Check size={16} className="text-primary" />
                ) : switchingToId === ws.id ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : null}
              </span>
              <WorkspaceMark workspace={ws} />
              <span className="flex-1 min-w-[2.5rem] truncate">{ws.name}</span>
              <RoleBadge role={ws.user_role} />
              {ws.member_count != null && (
                <span className="shrink-0 font-mono text-[11px] text-text-muted">
                  {t('workspaceSelector.memberCount', { count: ws.member_count })}
                </span>
              )}
            </button>
          ))}

          <div className="border-t border-border mt-1 pt-1">
            <button
              type="button"
              onClick={() => {
                onClose()
                navigate('/workspace')
              }}
              className={switcherRowClass}
            >
              <span className="w-4 shrink-0" />
              <Settings size={16} strokeWidth={1.5} className="shrink-0" />
              {t('workspaceSelector.workspaceSettings')}
            </button>
            <button
              type="button"
              onClick={() => {
                onClose()
                setCreateOpen(true)
              }}
              className={switcherRowClass}
            >
              <span className="w-4 shrink-0" />
              <Plus size={16} strokeWidth={1.5} className="shrink-0" />
              {t('workspaceSelector.createWorkspace')}
            </button>
          </div>
        </div>
      </BottomSheet>

      {/* Create-workspace modal (mount-per-use): rendered as a sibling of the
          sheet, so it survives the sheet's own exit animation. */}
      {createOpen && <CreateWorkspaceForm onClose={() => setCreateOpen(false)} />}
    </>
  )
}
