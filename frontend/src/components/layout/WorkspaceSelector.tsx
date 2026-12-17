import { useState, useRef, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { Check, Plus, Settings, ChevronDown, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useWorkspaceSwitch } from '../../hooks/useWorkspaceSwitch'
import { hasActiveOverlay } from '../../hooks/useOverlay'
import { controlHeightClass } from '../common/formStyles'
import RoleBadge from '../common/RoleBadge'
import WorkspaceMark from '../workspace/WorkspaceMark'
import CreateWorkspaceForm from './CreateWorkspaceForm'

interface WorkspaceSelectorProps {
  /** Icon-only trigger for the 56px tablet/collapsed rail; the panel widens past the rail. */
  collapsed?: boolean
}

export default function WorkspaceSelector({ collapsed = false }: WorkspaceSelectorProps) {
  const { t } = useTranslation('settings')
  const navigate = useNavigate()
  const { workspace, workspaces, isLoading } = useWorkspace()
  const { switchingToId, switchTo } = useWorkspaceSwitch()
  const [isOpen, setIsOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const dropdownRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  useEffect(() => {
    if (!isOpen) return
    function handleKeyDown(event: KeyboardEvent) {
      // Yield Escape while a Modal/BottomSheet is open - the overlay stack
      // owns the key then (topmost-only close).
      if (event.key === 'Escape' && !hasActiveOverlay()) {
        setIsOpen(false)
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [isOpen])

  return (
    <div className="relative" ref={dropdownRef}>
      {collapsed ? (
        <button
          onClick={() => setIsOpen(!isOpen)}
          disabled={isLoading}
          title={workspace ? workspace.name : t('workspaceSelector.noWorkspace')}
          aria-label={workspace ? t('workspaceSelector.workspaceAria', { name: workspace.name }) : t('workspaceSelector.noWorkspace')}
          className="flex items-center justify-center w-full py-2 min-h-[44px] pointer-coarse:min-w-[44px] rounded-sm text-text-muted hover:bg-surface-hover hover:text-text transition-colors disabled:opacity-50"
        >
          <WorkspaceMark workspace={workspace} />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          disabled={isLoading}
          className={`flex items-center gap-2 w-full px-3 py-2 rounded-sm border border-border bg-surface hover:bg-surface-hover transition-colors disabled:opacity-50 ${controlHeightClass}`}
        >
          <WorkspaceMark workspace={workspace} />
          <span className="text-sm font-medium text-text truncate flex-1 text-left">
            {workspace ? workspace.name : t('workspaceSelector.noWorkspace')}
          </span>
          <ChevronDown size={14} className={`text-text-muted transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </button>
      )}

      {isOpen && (
        <div
          className={`absolute top-full mt-1 bg-surface border border-border rounded-sm z-dropdown max-h-80 overflow-y-auto ${
            collapsed ? 'left-0 w-64' : 'left-0 right-0'
          }`}
        >
          {workspaces.map((ws) => (
            <button
              key={ws.id}
              type="button"
              onClick={() => switchTo(ws, () => setIsOpen(false))}
              disabled={switchingToId !== null}
              className={`flex items-center gap-2 w-full px-3 py-2 text-sm ${controlHeightClass} hover:bg-surface-hover transition-colors ${
                ws.id === workspace?.id ? 'bg-surface-hover' : ''
              }`}
            >
              <span className="w-4 shrink-0 flex items-center justify-center">
                {ws.id === workspace?.id ? (
                  <Check size={14} className="text-text" />
                ) : switchingToId === ws.id ? (
                  <Loader2 size={14} className="animate-spin text-text" />
                ) : null}
              </span>
              <WorkspaceMark workspace={ws} />
              <span className="truncate flex-1 text-left text-text">{ws.name}</span>
              <RoleBadge role={ws.user_role} />
            </button>
          ))}

          <div className="border-t border-border mt-1 pt-1">
            {/* What a workspace IS, said at the point of choosing (the same
                sentence the create form opens with): the list explains, the
                rows below act. */}
            <p className="px-3 py-2 text-xs text-text-muted">{t('workspaceSelector.explanation')}</p>
            <button
              type="button"
              onClick={() => {
                setIsOpen(false)
                setCreateOpen(true)
              }}
              className={`flex items-center gap-2 w-full px-3 py-2 text-sm text-text-muted ${controlHeightClass} hover:bg-surface-hover transition-colors`}
            >
              <Plus size={14} />
              {t('createWorkspace.title')}
            </button>
            <button
              onClick={() => {
                setIsOpen(false)
                navigate('/workspace')
              }}
              className={`flex items-center gap-2 w-full px-3 py-2 text-sm text-text-muted ${controlHeightClass} hover:bg-surface-hover transition-colors`}
            >
              <Settings size={14} />
              {t('workspaceSelector.workspaceSettings')}
            </button>
          </div>
        </div>
      )}

      {/* Create-workspace modal (mount-per-use): the row above closes this
          dropdown before opening it, so Escape only ever faces one layer. */}
      {createOpen && <CreateWorkspaceForm onClose={() => setCreateOpen(false)} />}
    </div>
  )
}
