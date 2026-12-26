import { useState } from 'react'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { Bell, ChevronLeft, ChevronDown, Search, User } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { controlHeightClass, iconButtonClass } from '../common/formStyles'
import { openPageSearch } from '../common/CommandPalette'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useUnreadNotifications } from '../../hooks/useNotifications'
import NotificationBadge from '../notifications/NotificationBadge'
import WorkspaceMark from '../workspace/WorkspaceMark'
import { useAccountMenu } from './AccountMenuContext'
import WorkspaceSwitcherSheet from './WorkspaceSwitcherSheet'

interface PageHeaderProps {
  /** Page title. UI text - callers pass a t()'d string. */
  title: string
  /** Context breadcrumb ("Feb 2026 / Example Account"). Caller-derived data,
      rendered in the metadata register; not translated here. */
  breadcrumb?: string
  /** Route path for the leading back affordance. Omit to hide the button. */
  backTo?: string
  /** Back-navigation override. When provided the back button calls this
      (e.g. navigate(-1), a POP) instead of pushing backTo; backTo still
      gates whether the button renders. */
  onBack?: () => void
  /** Page-level action buttons, right-aligned on the row. */
  actions?: ReactNode
  /** Phone-only account actions (search, notifications and profile icon
      buttons, hidden from sm up). */
  showAccountActions?: boolean
}

// Row height is a MIN-HEIGHT composition, not a fixed h-8: coarse-pointer
// tablets must fit 44px controls (controlHeightClass floor) and phones get
// the 48px row. The max-sm floor carries the important suffix because
// pointer-coarse rules compile AFTER max-sm rules in the sheet (verified
// offsets in dist/assets/*.css), and 48px must win when both match a phone.
const ROW_CLASS =
  'flex flex-wrap items-center justify-between gap-y-3 min-h-8 pointer-coarse:min-h-[44px] max-sm:min-h-12! mb-6'

// The phone-only workspace strip: a full-width tap target under the title
// line (flex-wrap puts a w-full child on its own line). Hidden from sm up,
// where the sidebar's workspace selector takes over - CSS gating, never a
// JS width branch, so nothing unmounts at the 640px crossing.
const WORKSPACE_STRIP_CLASS =
  `flex items-center gap-2 w-full min-w-0 px-2 rounded-sm text-left text-text hover:bg-surface-hover hover:text-text transition-colors ` +
  `focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus sm:hidden ${controlHeightClass}`

/** The phone's way to the notifications: the sidebar row does not exist there. */
function PhoneBell() {
  const { t } = useTranslation('nav')
  const navigate = useNavigate()
  const count = useUnreadNotifications()
  return (
    <button
      type="button"
      data-tour="notifications"
      onClick={() => navigate('/notifications')}
      aria-label={count > 0 ? t('notificationsWithCount', { count }) : t('notifications')}
      className={`${iconButtonClass} relative`}
    >
      <Bell size={16} strokeWidth={1.5} aria-hidden="true" />
      <NotificationBadge count={count} className="absolute top-1 right-0" />
    </button>
  )
}

export default function PageHeader({ title, breadcrumb, backTo, onBack, actions, showAccountActions }: PageHeaderProps) {
  const { t } = useTranslation('common')
  const { t: tSettings } = useTranslation('settings')
  const navigate = useNavigate()
  const { open: openAccountMenu } = useAccountMenu()
  const { workspace, workspaces } = useWorkspace()
  const [switcherOpen, setSwitcherOpen] = useState(false)
  // Switching only exists with something to switch to; a single workspace
  // shows neither the strip nor the sheet.
  const showWorkspaceSwitcher = workspace != null && workspaces.length >= 2
  // Hoisted out of JSX: the settings translator is aliased, and an aliased
  // t() call inside JSX position trips the literal-string lint.
  const workspaceAria = workspace != null && showWorkspaceSwitcher
    ? tSettings('workspaceSelector.workspaceAria', { name: workspace.name })
    : undefined

  return (
    <>
      <header className={ROW_CLASS}>
        <div className="flex items-center gap-3 min-w-0">
          {backTo && (
            <button
              type="button"
              onClick={onBack ?? (() => navigate(backTo))}
              aria-label={t('pageHeader.back')}
              className={iconButtonClass}
            >
              <ChevronLeft size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          )}
          {/* On phones the account buttons need the width; the pages that
              show both repeat the breadcrumb's date in their own controls. */}
          {breadcrumb && (
            <span className={`font-mono text-[11px] text-text-muted truncate ${showAccountActions ? 'max-sm:hidden' : ''}`}>{breadcrumb}</span>
          )}
          {breadcrumb && (
            <span className={`text-text-muted ${showAccountActions ? 'max-sm:hidden' : ''}`} aria-hidden="true">/</span>
          )}
          {/* Route-focus target: the layout's route-focus hook lands here
              on navigation. tabIndex={-1} + outline-hidden is Modal's
              focused-panel shape - programmatic focus, out of tab order,
              no ring. */}
          <h1 tabIndex={-1} className="text-base font-semibold text-text outline-hidden">{title}</h1>
        </div>
        {showAccountActions && (
          // Phone-only group (hidden from sm up): same icon-button register
          // as the back affordance, coarse-pointer width floor included.
          <div className="flex items-center gap-2 sm:hidden">
            <button
              type="button"
              data-tour="search"
              onClick={openPageSearch}
              aria-label={t('pageHeader.search')}
              className={iconButtonClass}
            >
              <Search size={16} strokeWidth={1.5} aria-hidden="true" />
            </button>
            <PhoneBell />
            <button
              type="button"
              data-tour="menu"
              onClick={openAccountMenu}
              aria-label={t('pageHeader.profile')}
              className={iconButtonClass}
            >
              <User size={16} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        )}
        {showWorkspaceSwitcher && (
          // After the phone action pair in DOM order so flex-wrap lines the
          // strip up under the title row, above the page's own actions.
          <button
            type="button"
            onClick={() => setSwitcherOpen(true)}
            aria-label={workspaceAria}
            className={WORKSPACE_STRIP_CLASS}
          >
            <WorkspaceMark workspace={workspace} />
            <span className="flex-1 min-w-[2.5rem] truncate text-sm font-medium">{workspace.name}</span>
            <ChevronDown size={14} strokeWidth={1.5} className="text-text-muted shrink-0" aria-hidden="true" />
          </button>
        )}
        {actions && (
          <div className="flex gap-2 items-center max-sm:w-full max-sm:justify-end">{actions}</div>
        )}
      </header>
      {showWorkspaceSwitcher && (
        <WorkspaceSwitcherSheet open={switcherOpen} onClose={() => setSwitcherOpen(false)} />
      )}
    </>
  )
}
