import { useRef, useState } from 'react'
import { NavLink, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { FileText, Landmark, LayoutDashboard, Plus, Wallet } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { usePermissions } from '../../hooks/usePermissions'
import { useReceiptEntryPoints } from '../../hooks/useReceipts'
import { useFavorites } from '../../hooks/useFavorites'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { useOverlayActive } from '../../hooks/useOverlay'
import ActionSheet from '../common/ActionSheet'
import { intListParam } from '../../utils/params'
import { formatAmount } from '../../utils/format'

interface TabProps {
  to: string
  label: string
  icon: LucideIcon
  exact?: boolean
  // Sibling routes (prefix match) that also light this tab. NavLink's own
  // match covers only `to`, so a tab standing for several routes derives
  // its active state from the live pathname instead.
  activeFor?: readonly string[]
  /** The guided tour's name for this tab. */
  tour?: string
}

// components.md §19: 20px icons, 10px uppercase labels, active = text-primary.
function Tab({ to, label, icon: Icon, exact = false, activeFor, tour }: TabProps) {
  const location = useLocation()
  const tabClass = (active: boolean) =>
    `flex-1 flex flex-col items-center gap-0.5 pt-1.5 pb-2 min-h-[44px] transition-colors ${
      active ? 'text-primary' : 'text-text-muted'
    }`
  return (
    <NavLink
      to={to}
      end={exact}
      data-tour={tour}
      className={
        activeFor
          ? () => tabClass(activeFor.some((prefix) => location.pathname.startsWith(prefix)))
          : ({ isActive }) => tabClass(isActive)
      }
    >
      <Icon size={20} strokeWidth={1.5} />
      <span className="text-[10px] font-medium uppercase tracking-wider">{label}</span>
    </NavLink>
  )
}

/**
 * Mobile navigation shell (M4): five-slot bottom bar (Home, Activity, FAB,
 * Accounts, Budgets); the FAB navigates to /new. The account menu lives
 * in AccountMenuSheet, opened from the page-header profile button.
 */
export default function BottomNav() {
  const { t } = useTranslation('nav')
  const { workspace } = useWorkspace()
  const { canWrite } = usePermissions()
  const { readyCount } = useReceiptEntryPoints()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const isTouch = useIsTouch()
  // The long-press menu's rows: the first five favorites by position.
  const { data: quickFavorites = [] } = useFavorites(workspace != null)
  const [quickSheetOpen, setQuickSheetOpen] = useState(false)
  // Any blocking overlay (modal, sheet, viewer) dims the screen; an opaque
  // nav would read through the 20% scrim as a lighter band, so it hides
  // instead. visibility:hidden keeps the nav mounted - state, refs and the
  // long-press timer survive - while dropping it from the tab order.
  const overlayOpen = useOverlayActive()

  // The add button navigates to /new - no action sheet. Carry rules follow
  // ActivityTabs' carrySearch: the account filter travels only when the URL
  // holds exactly one id (/new seeds a single account, never a CSV), and
  // /transfers also carries type=transfer - a scope change, not a copy.
  const handleQuickAdd = () => {
    const next = new URLSearchParams()
    if (location.pathname === '/transfers') next.set('type', 'transfer')
    const accountIds = intListParam(searchParams, 'account')
    if (accountIds.length === 1) next.set('account', String(accountIds[0]))
    const search = next.toString()
    // Plain push, never replace: Back returns to the list the user left.
    navigate(`/new${search ? `?${search}` : ''}`)
  }

  // Long-press shortcut (touch only): a press held 500 ms without moving
  // more than 10 px opens the favorites sheet; the release after a fired
  // long press must NOT navigate, so the click consumes the flag. Gesture
  // state lives in one ref (the pending timer, the down point, the fired
  // flag); React state only at the phase boundary (the sheet opening).
  // Every path cancels the timer: release, pointercancel, a move past the
  // slop, or the pointer leaving the button.
  const pressRef = useRef<{ timer: number; startX: number; startY: number; fired: boolean } | null>(null)
  const cancelPress = () => {
    if (pressRef.current === null) return
    window.clearTimeout(pressRef.current.timer)
    pressRef.current = null
  }
  const handlePressStart = (e: React.PointerEvent<HTMLButtonElement>) => {
    cancelPress()
    // Nothing to open with no favorites - a plain tap then always navigates.
    if (!isTouch || quickFavorites.length === 0) return
    const startX = e.clientX
    const startY = e.clientY
    const timer = window.setTimeout(() => {
      if (pressRef.current === null) return
      pressRef.current.fired = true
      setQuickSheetOpen(true)
    }, 500)
    pressRef.current = { timer, startX, startY, fired: false }
  }
  const handlePressMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const press = pressRef.current
    if (press === null || press.fired) return
    if (Math.hypot(e.clientX - press.startX, e.clientY - press.startY) > 10) cancelPress()
  }
  const handlePressEnd = () => {
    const press = pressRef.current
    // A fired long press keeps its flag for the click that follows.
    if (press !== null && !press.fired) cancelPress()
  }
  const handlePressCancel = () => cancelPress()
  const handlePressLeave = () => {
    const press = pressRef.current
    if (press !== null && !press.fired) cancelPress()
  }
  const handleQuickAddClick = () => {
    const fired = pressRef.current?.fired ?? false
    cancelPress()
    if (fired) return
    handleQuickAdd()
  }

  const quickFavoriteActions = quickFavorites.slice(0, 5).map((favorite) => ({
    label:
      favorite.amount !== null ? `${favorite.name} (${formatAmount(favorite.amount)})` : favorite.name,
    onSelect: () => navigate(`/new?favorite=${favorite.id}`),
  }))

  // Mounted at every width, hidden from sm up - the single-tree layout's
  // CSS gate (PageHeader account-actions precedent).
  return (
    <nav
      className={`fixed bottom-0 left-0 right-0 z-bottom-nav bg-surface border-t border-border flex items-end pb-safe sm:hidden ${
        overlayOpen ? 'invisible' : ''
      }`}
    >
      <Tab to="/" label={t('home')} icon={LayoutDashboard} exact tour="nav-home" />
      <Tab
        to="/transactions"
        label={t('activity')}
        icon={FileText}
        activeFor={['/transactions', '/planned', '/transfers', '/receipts']}
      />

      {/* Center FAB slot - kept even when hidden (viewer role, no workspace,
          or on /new itself, where the page already IS the create form) so
          the four tabs don't shift. */}
      <div className="flex-1 flex flex-col items-center">
        {workspace && canWrite && location.pathname !== '/new' && (
          /* Long-press guards: manipulation keeps panning alive (a scroll
             starting on the button still pans and cancels the hold) while
             double-tap zoom and the OS text-selection callout stay off the
             500 ms hold. */
          <button
            type="button"
            data-tour="add"
            onClick={handleQuickAddClick}
            onPointerDown={handlePressStart}
            onPointerMove={handlePressMove}
            onPointerUp={handlePressEnd}
            onPointerCancel={handlePressCancel}
            onPointerLeave={handlePressLeave}
            aria-label={t('addRecord')}
            className="touch-manipulation select-none [-webkit-touch-callout:none] -mt-5 relative w-12 h-12 bg-primary border border-border rounded-sm flex items-center justify-center text-background hover:bg-primary-hover active:scale-95 transition-all"
          >
            <Plus size={20} strokeWidth={1.5} />
            {readyCount > 0 && (
              <span
                aria-hidden="true"
                className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-negative ring-2 ring-surface"
              />
            )}
          </button>
        )}
      </div>

      <Tab to="/accounts" label={t('accounts')} icon={Landmark} tour="nav-accounts" />
      <Tab to="/budgets" label={t('budgets')} icon={Wallet} tour="nav-budgets" />

      {/* Long-press favorites menu (touch shortcut; the chips row on /new is
          its visible equivalent). Lives inside the nav so it hides with the
          phone-only bar - as a DOM child it would inherit the nav's
          visibility:hidden even past fixed positioning, so this wrapper
          restores visibility for the sheet while the nav itself stays
          hidden. The wrapper is an empty, zero-width flex item whenever the
          sheet is unmounted. */}
      <div className="visible">
        <ActionSheet
          open={quickSheetOpen}
          onClose={() => setQuickSheetOpen(false)}
          title={t('favoritesTitle')}
          actions={quickFavoriteActions}
        />
      </div>
    </nav>
  )
}
