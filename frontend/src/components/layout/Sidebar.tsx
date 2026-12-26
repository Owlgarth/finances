import { Link, NavLink, useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  Bell,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  EyeOff,
  FileText,
  Landmark,
  LayoutDashboard,
  ListPlus,
  Search,
  Settings,
  Wallet,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { reportsApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useUserPreferences } from '../../contexts/UserPreferencesContext'
import { useVisibleBookmarks } from '../../hooks/useBookmarks'
import { useBookmarkSummaryLookups } from '../../hooks/useBookmarkSummaries'
import { useAccounts, useBudgets, useMultiCurrency } from '../../hooks/useDomain'
import { useUnreadNotifications } from '../../hooks/useNotifications'
import { bookmarkIsActive, bookmarkLinkState, bookmarkTargetPath } from '../../utils/bookmarks'
import { describeView } from '../../utils/bookmarkSummary'
import { formatAmount } from '../../utils/format'
import { BookmarkGlyph } from '../bookmarks/bookmarkMeta'
import NotificationBadge from '../notifications/NotificationBadge'
import { recordGlyph } from '../common/IconColorPicker'
import { isMacLike, openPageSearch } from '../common/CommandPalette'
import { controlHeightClass } from '../common/formStyles'
import WorkspaceMark from '../workspace/WorkspaceMark'
import NavGroup from './NavGroup'
import UserMenu from './UserMenu'
import WorkspaceSelector from './WorkspaceSelector'

// The Activity destination covers all three list routes. NavLink's own
// matching lights only the link's own path, so the Activity row styles
// itself from the live location instead (the bookmark-row idiom); NavLink
// still sets aria-current from its own match - the class carries the
// visual state on the other two routes.
const ACTIVITY_ROUTES = ['/transactions', '/planned', '/transfers', '/receipts'] as const

// The rows under Activity, named as the page's own tabs and titles are.
const ACTIVITY_ROWS = [
  { to: '/transactions', labelKey: 'transactions' },
  { to: '/planned', labelKey: 'planned' },
  { to: '/transfers', labelKey: 'transfers' },
] as const

// Sub-lists cap at six rows; a View-all link covers the rest.
const SUB_ROW_CAP = 6

// Shared row register for item and footer rows. The control-height constant
// holds the 32px fine-pointer row and lifts it to the 44px touch floor on
// coarse pointers; the coarse width floor widens the collapsed rail's
// icon-only rows into 44px squares (the row overflows the narrow nav content
// box into its padding, still inside the rail) without moving the icons.
function navRowClass(active: boolean): string {
  return `flex items-center gap-3 px-3 py-2 rounded-sm transition-colors mb-1 group
    ${controlHeightClass} pointer-coarse:min-w-[44px]
    border-l-2 ${active
      ? 'bg-surface-hover border-primary text-text font-medium'
      : 'border-transparent text-text-muted hover:bg-surface-hover hover:text-text'
    }`
}

// Sub-row register: the item rhythm, indented to the parent's label
// (px-3 + 14px icon + gap-3 = 38px). Padding sides are spelled out
// separately - stacking pl-* on px-* would resolve through compiled-sheet
// order of logical vs physical padding utilities. The tighter gap-2 fits
// an excluded account row's "Left out" icon beside the name, and the clip
// keeps a too-wide child inside the row instead of painting over the
// right padding.
function subRowClass(active: boolean): string {
  return `flex items-center gap-2 overflow-hidden py-2 pl-[38px] pr-3 rounded-sm transition-colors mb-1
    ${controlHeightClass}
    border-l-2 ${active
      ? 'bg-surface-hover border-primary text-text font-medium'
      : 'border-transparent text-text-muted hover:bg-surface-hover hover:text-text'
    }`
}

// Nav region, mounted only with a workspace: the balances/budgets queries
// here are workspace-scoped GETs with no enabled flag, and the domain-hook
// precedent gates them at the mount instead.
function SidebarNav({ collapsed }: { collapsed: boolean }) {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('nav')
  // The bookmarks-ns translator feeds the plain-words summaries (it is
  // never called in JSX directly - the linter only recognizes the
  // unaliased t() callee, so every aliased call is hoisted to a const).
  const { t: tBookmarks } = useTranslation('bookmarks')
  const location = useLocation()
  const { any: anyBookmarks, visible: visibleBookmarks } = useVisibleBookmarks()
  const summaryLookups = useBookmarkSummaryLookups()
  const { calendarStartDay } = useUserPreferences()
  const multiCurrency = useMultiCurrency()
  const unreadCount = useUnreadNotifications()
  // Same key as the Dashboard/Accounts balances view: saves elsewhere in
  // the app invalidate the ['current-balances'] prefix, so this entry
  // refreshes with zero extra wiring.
  const { data: balances } = useQuery({
    queryKey: wsKey(workspace?.id, ['current-balances', false]),
    queryFn: () => reportsApi.currentBalances(false),
  })
  const { data: budgets = [] } = useBudgets(false)
  // Appearance glyphs for the account sub-rows: the balances report carries
  // ids and figures only, so the icon/color come from the accounts list
  // (shared cache entry; a row missing here simply renders without a glyph).
  const { data: accounts = [] } = useAccounts()
  const accountsById = new Map(accounts.map((a) => [a.id, a]))

  const accountRows = balances?.accounts ?? []
  const cappedAccounts = accountRows.slice(0, SUB_ROW_CAP)
  const cappedBudgets = budgets.slice(0, SUB_ROW_CAP)

  return (
    <nav className={`flex-1 overflow-y-auto py-2 ${collapsed ? 'px-[5px]' : 'px-2'}`}>
      <button
        type="button"
        data-tour="search"
        onClick={openPageSearch}
        title={collapsed ? t('search') : undefined}
        className={`w-full flex items-center gap-3 px-3 py-2 rounded-sm transition-colors mb-1 ${controlHeightClass} pointer-coarse:min-w-[44px] text-text-muted hover:bg-surface-hover hover:text-text`}
      >
        <Search size={14} className="shrink-0" />
        {!collapsed && (
          <>
            <span className="font-mono text-xs uppercase tracking-wider flex-1 text-left">{t('search')}</span>
            <kbd className="text-[10px] font-mono border border-border rounded-sm px-1 py-0.5 text-text-muted">
              {isMacLike ? '⌘K' : 'Ctrl K'}
            </kbd>
          </>
        )}
      </button>
      <NavLink
        to="/"
        end
        data-tour="nav-home"
        className={({ isActive }) => navRowClass(isActive)}
        title={collapsed ? t('home') : undefined}
      >
        <LayoutDashboard size={14} className="shrink-0" />
        {!collapsed && <span className="font-mono text-xs uppercase tracking-wider">{t('home')}</span>}
      </NavLink>
      <NavLink
        to="/notifications"
        data-tour="notifications"
        className={({ isActive }) => `${navRowClass(isActive)} relative`}
        title={collapsed ? t('notifications') : undefined}
        aria-label={unreadCount > 0 ? t('notificationsWithCount', { count: unreadCount }) : t('notifications')}
      >
        <Bell size={14} className="shrink-0" />
        {!collapsed && (
          <span className="font-mono text-xs uppercase tracking-wider flex-1">{t('notifications')}</span>
        )}
        <NotificationBadge count={unreadCount} className={collapsed ? 'absolute top-0 right-0' : ''} />
      </NavLink>
      <NavGroup
        id="activity"
        name={t('activity')}
        collapsed={collapsed}
        row={
          <NavLink
            to="/transactions"
            className={() =>
              navRowClass(ACTIVITY_ROUTES.some((route) => location.pathname.startsWith(route)))
            }
            title={collapsed ? t('activity') : undefined}
          >
            <FileText size={14} className="shrink-0" />
            {!collapsed && <span className="font-mono text-xs uppercase tracking-wider">{t('activity')}</span>}
          </NavLink>
        }
      >
        {ACTIVITY_ROWS.map(({ to, labelKey }) => (
          <NavLink key={to} to={to} className={({ isActive }) => subRowClass(isActive)}>
            <span className="font-mono text-xs uppercase tracking-wider truncate">{t(labelKey)}</span>
          </NavLink>
        ))}
      </NavGroup>
      {/* The calendar sits right after Activity - it is Activity's view
          across dates, not a fifth destination. It owns /calendar alone,
          so NavLink's own active match is the right signal here. */}
      <NavLink
        to="/calendar"
        className={({ isActive }) => navRowClass(isActive)}
        title={collapsed ? t('calendar') : undefined}
      >
        <CalendarDays size={14} className="shrink-0" />
        {!collapsed && <span className="font-mono text-xs uppercase tracking-wider">{t('calendar')}</span>}
      </NavLink>
      <NavGroup
        id="accounts"
        name={t('accounts')}
        collapsed={collapsed}
        row={
          <NavLink
            to="/accounts"
            data-tour="nav-accounts"
            className={({ isActive }) => navRowClass(isActive)}
            title={collapsed ? t('accounts') : undefined}
          >
            <Landmark size={14} className="shrink-0" />
            {!collapsed && <span className="font-mono text-xs uppercase tracking-wider">{t('accounts')}</span>}
          </NavLink>
        }
      >
        {/* Per-account destinations (the budget sub-row precedent): NavLink
            with no end - segment-aware matching lights only the open
            account's row and cannot collide /accounts/5 with /accounts/55. */}
        {cappedAccounts.map((a) => (
          <NavLink
            key={a.account_id}
            to={`/accounts/${a.account_id}`}
            className={({ isActive }) => subRowClass(isActive)}
            title={a.exclude_from_totals ? t('leftOut') : undefined}
          >
            {recordGlyph(accountsById.get(a.account_id) ?? { icon: null, color: null })}
            <span className="font-mono text-xs uppercase tracking-wider truncate flex-1 min-w-[2.5rem] text-left">
              {a.account_name}
            </span>
            {/* Truncation order inside the row: the name flexes against
                its width floor and ellipsizes first; the amount gives up
                only what is still missing after that. The row's own clip
                is the guarantee nothing paints over the right padding. */}
            <span className="font-mono text-xs truncate">
              {formatAmount(a.balance)} {multiCurrency ? a.currency_code : ''}
            </span>
            {/* The exclusion mark is an icon, not color alone: the
                accessible name and tooltip carry the "Left out" wording,
                and a fixed 12px glyph cannot be squeezed into an ellipsis
                sliver the way the old text mark could. */}
            {a.exclude_from_totals && (
              <span
                role="img"
                aria-label={t('leftOut')}
                title={t('leftOut')}
                className="flex items-center shrink-0 text-text-muted"
              >
                <EyeOff size={12} aria-hidden="true" />
              </span>
            )}
          </NavLink>
        ))}
        {accountRows.length > SUB_ROW_CAP && (
          <Link to="/accounts" className={subRowClass(false)}>
            <span className="font-mono text-xs uppercase tracking-wider">{t('viewAllAccounts')}</span>
          </Link>
        )}
      </NavGroup>
      <NavGroup
        id="budgets"
        name={t('budgets')}
        collapsed={collapsed}
        row={
          <NavLink
            to="/budgets"
            data-tour="nav-budgets"
            className={({ isActive }) => navRowClass(isActive)}
            title={collapsed ? t('budgets') : undefined}
          >
            <Wallet size={14} className="shrink-0" />
            {!collapsed && <span className="font-mono text-xs uppercase tracking-wider">{t('budgets')}</span>}
          </NavLink>
        }
      >
        {cappedBudgets.map((b) => (
          <NavLink
            key={b.id}
            to={`/budgets/${b.id}`}
            className={({ isActive }) => subRowClass(isActive)}
          >
            {recordGlyph(b)}
            <span className="font-mono text-xs uppercase tracking-wider truncate">{b.name}</span>
          </NavLink>
        ))}
        {budgets.length > SUB_ROW_CAP && (
          <Link to="/budgets" className={subRowClass(false)}>
            <span className="font-mono text-xs uppercase tracking-wider">{t('viewAllBudgets')}</span>
          </Link>
        )}
      </NavGroup>
      {anyBookmarks && (
        <>
          <div className="border-t border-border mx-1 my-2" aria-hidden="true" />
          <div>
            {!collapsed && (
              <div className="px-3 pt-1 pb-1 text-[11px] font-medium uppercase tracking-wider text-text-muted truncate">
                {t('bookmarks')}
              </div>
            )}
            {visibleBookmarks.map((b) => {
              // The plain-words summary as the row tooltip: what the bookmark opens,
              // in words. A collapsed row carries its name too - the glyph
              // alone shows nothing else.
              const summary = describeView(
                b.kind,
                b.params,
                {
                  ...summaryLookups,
                  budgetName: b.budget_name,
                  accountName: b.account_name,
                  currencyCode: b.currency_code,
                },
                tBookmarks,
              )
              return (
                <NavLink
                  key={b.id}
                  to={bookmarkTargetPath(b, calendarStartDay)}
                  state={bookmarkLinkState(b)}
                  className={() =>
                    `flex items-center gap-3 px-3 py-2 rounded-sm transition-colors mb-1
                    ${controlHeightClass} pointer-coarse:min-w-[44px]
                    border-l-2 ${bookmarkIsActive(b, location, calendarStartDay)
                      ? 'bg-surface-hover border-primary text-text font-medium'
                      : 'border-transparent text-text-muted hover:bg-surface-hover hover:text-text'
                    }`
                  }
                  title={collapsed ? `${b.name} · ${summary}` : summary}
                >
                  <BookmarkGlyph bookmark={b} size={14} />
                  {!collapsed && (
                    <span className="font-mono text-xs uppercase tracking-wider truncate">{b.name}</span>
                  )}
                </NavLink>
              )
            })}
            <NavLink
              to="/bookmarks"
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2 rounded-sm transition-colors mb-1
                ${controlHeightClass} pointer-coarse:min-w-[44px]
                border-l-2 ${isActive
                  ? 'bg-surface-hover border-primary text-text font-medium'
                  : 'border-transparent text-text-muted hover:bg-surface-hover hover:text-text'
                }`
              }
              title={collapsed ? t('bookmarksManage') : undefined}
            >
              <ListPlus size={14} className="shrink-0" />
              {!collapsed && (
                <span className="font-mono text-xs uppercase tracking-wider">{t('bookmarksManage')}</span>
              )}
            </NavLink>
          </div>
        </>
      )}
    </nav>
  )
}

interface SidebarProps {
  collapsed: boolean
  onToggleCollapse: () => void
}

export default function Sidebar({ collapsed, onToggleCollapse }: SidebarProps) {
  const { t } = useTranslation('nav')
  const { workspace } = useWorkspace()

  return (
    <>
      <aside
        className={`flex flex-col h-full bg-surface border-r border-border transition-all duration-200 z-sidebar
          ${collapsed ? 'w-14' : 'w-60'}`}
      >
        {/* Logo + collapse toggle */}
        <div className="flex items-center justify-between p-4 shrink-0 mb-4">
          {!collapsed && (
            <span className="font-sans font-semibold text-primary text-base tracking-tight select-none whitespace-nowrap">Owlgarth Finances</span>
          )}
          {/* Visual size stays a small chrome glyph; touch-hit grows the tap
              area to the 44px square on coarse pointers, centered on the
              button so the header layout does not move. */}
          <button
            type="button"
            onClick={onToggleCollapse}
            className={`p-1.5 rounded-sm text-text-muted hover:text-text hover:bg-surface-hover transition-colors touch-hit
              ${collapsed ? 'mx-auto' : ''}`}
            aria-label={collapsed ? t('expandSidebar') : t('collapseSidebar')}
          >
            {collapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
          </button>
        </div>

        {/* Workspace selector - icon-only in the collapsed rail (responsive.md tablet spec) */}
        <div className={`shrink-0 mt-3 ${collapsed ? 'p-2' : 'p-3 space-y-3'}`}>
          <WorkspaceSelector collapsed={collapsed} />
        </div>

        {/* Nav links */}
        {workspace ? (
          <SidebarNav collapsed={collapsed} />
        ) : (
          <div className="flex-1 flex items-center justify-center p-4">
            <div className="text-center">
              <p className="text-sm text-text-muted mb-2">{t('noWorkspace')}</p>
              <p className="text-xs text-text-muted">
                {t('noWorkspaceHint')}
              </p>
            </div>
          </div>
        )}

        {/* Bottom: workspace footer rows above the user menu. Rows carry
            their own mb-1 (the nav-region rhythm), so the container sets
            no space-y. */}
        <div className="p-2 shrink-0 py-3 mt-3">
          {workspace && (
            <>
              <div className="border-t border-border mx-1 my-2" aria-hidden="true" />
              {/* The workspace's own footer row, wearing its mark (never an
                  accounts glyph), opening the workspace page. NavLink so the
                  row lights up while any section of that page is open. */}
              <NavLink
                to="/workspace"
                className={({ isActive }) => navRowClass(isActive)}
                title={collapsed ? t('workspace') : undefined}
              >
                <WorkspaceMark workspace={workspace} size={14} />
                {!collapsed && <span className="font-mono text-xs uppercase tracking-wider">{t('workspace')}</span>}
              </NavLink>
              <NavLink
                to="/settings"
                className={({ isActive }) => navRowClass(isActive)}
                title={collapsed ? t('settings') : undefined}
              >
                <Settings size={14} className="shrink-0" />
                {!collapsed && <span className="font-mono text-xs uppercase tracking-wider">{t('settings')}</span>}
              </NavLink>
            </>
          )}
          <UserMenu collapsed={collapsed} />
        </div>
      </aside>
    </>
  )
}
