import { useId, useState } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  Globe,
  ListPlus,
  Loader2,
  LogOut,
  Plus,
  Route,
  RotateCw,
  Search,
  Settings,
  ZoomIn,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../../contexts/AuthContext'
import { useUserPreferences } from '../../contexts/UserPreferencesContext'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useVisibleBookmarks } from '../../hooks/useBookmarks'
import { useWorkspaceSwitch } from '../../hooks/useWorkspaceSwitch'
import { useLanguage } from '../../i18n/LanguageContext'
import { bookmarkIsActive, bookmarkLinkState, bookmarkTargetPath } from '../../utils/bookmarks'
import { isZoomDisabled, setZoomDisabled } from '../../utils/zoomLock'
import { BookmarkGlyph } from '../bookmarks/bookmarkMeta'
import { openPageSearch } from '../common/CommandPalette'
import BottomSheet from '../common/BottomSheet'
import Switch from '../common/Switch'
import RoleBadge from '../common/RoleBadge'
import WorkspaceMark from '../workspace/WorkspaceMark'
import CreateWorkspaceForm from './CreateWorkspaceForm'
import LanguageModal from './LanguageModal'
import ThemeToggleRow from './ThemeToggleRow'
import { useAccountMenu } from './AccountMenuContext'
import registry from '../../../../backend/common/languages.json'

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-4 pt-3 pb-1 text-[11px] font-medium uppercase tracking-wider text-text-muted truncate">
      {children}
    </div>
  )
}

const moreRowClass =
  'w-full min-h-[44px] px-4 flex items-center gap-3 text-sm text-left text-text transition-colors active:bg-surface-hover disabled:opacity-50'

/**
 * Account menu sheet (phones): the workspace group (its page, switching,
 * create), pinned bookmarks, the user group (settings, theme, language,
 * zoom) and Log out last, under its own divider. Opened from page headers'
 * profile button through AccountMenuContext.
 */
export default function AccountMenuSheet() {
  const { t } = useTranslation('nav')
  // The create-workspace row carries its own action key (the modal's title
  // keeps its noun form in pl and uk); the settings translator is aliased
  // because nav's t() does not type-resolve cross-namespace keys, and the
  // label is hoisted to a const because the literal-string lint only skips
  // the unaliased t in JSX positions.
  const { t: tSettings } = useTranslation('settings')
  const createWorkspaceLabel = tSettings('createWorkspace.open')
  const { t: tTour } = useTranslation('tour')
  const tourLabel = tTour('open')
  const location = useLocation()
  const navigate = useNavigate()
  const { logout } = useAuth()
  const { workspace, workspaces } = useWorkspace()
  const { switchingToId, switchTo } = useWorkspaceSwitch()
  const { language } = useLanguage()
  // Shared derivation (hooks/useBookmarks): the sheet's bookmarks section
  // follows the same visibility rule as the sidebar's.
  const { any: anyBookmarks, visible: visibleBookmarks } = useVisibleBookmarks()
  const { calendarStartDay } = useUserPreferences()
  const { openTick } = useAccountMenu()

  const [moreOpen, setMoreOpen] = useState(false)
  // Mirrors the stored zoom preference (utils/zoomLock) for the Switch.
  const [zoomLocked, setZoomLocked] = useState(isZoomDisabled)
  const [createWorkspaceOpen, setCreateWorkspaceOpen] = useState(false)
  // Language picker modal; the sheet closes itself before this opens.
  const [langOpen, setLangOpen] = useState(false)
  // The switch rows live in a collapsed region so the group's navigation
  // rows stay within thumb reach; with fewer than two workspaces there is
  // nothing to switch between and no region at all.
  const [switchOpen, setSwitchOpen] = useState(false)
  // Reload exists only in the installed app (a browser tab has its own
  // refresh control); the display mode does not change while the sheet is
  // mounted, so one read at mount is enough.
  const [isStandalone] = useState(() => window.matchMedia('(display-mode: standalone)').matches)
  // One id for the switch region's aria-controls/id pair.
  const switchRegionId = useId()

  // Close the sheet when navigation happens from inside it; the create
  // and language modals follow suit so no modal outlives the page it was
  // opened on. Prev-path render adjust (P3): NavLink taps and browser
  // back/forward change the location with no event handler this component
  // sees, so there is no P4 seam. The key is pathname PLUS search: bookmark
  // rows navigate same-pathname-different-filters (a transactions bookmark
  // tapped from /transactions), which a pathname-only latch would never
  // see. The latch initializes to the current path, so unlike the old
  // effect it does not fire on mount - where all three flags are already
  // false (the old mount-run was a no-op).
  const [prevPath, setPrevPath] = useState(location.pathname + location.search)
  if (prevPath !== location.pathname + location.search) {
    setPrevPath(location.pathname + location.search)
    setMoreOpen(false)
    setCreateWorkspaceOpen(false)
    setLangOpen(false)
  }

  // Open requests arrive from outside this component (page headers'
  // profile button) as a monotonic tick; this render-adjust turns each
  // new tick into an open. Self-disproving latch: setSeenOpenTick lands on the
  // tick's own value, so the adjust runs exactly once per request and
  // nothing fires on mount.
  const [seenOpenTick, setSeenOpenTick] = useState(openTick)
  if (seenOpenTick !== openTick) {
    setSeenOpenTick(openTick)
    setMoreOpen(true)
  }

  const activeLanguage = registry.languages.find((l) => l.code === language)

  return (
    <>
      {/* Announces the name its trigger (the page headers' profile button)
          announces: the sheet is the menu that button opens. */}
      <BottomSheet
        open={moreOpen}
        onClose={() => setMoreOpen(false)}
        aria-label={t('profile')}
      >
        <div className="pb-2">
          <button
            type="button"
            onClick={() => {
              setMoreOpen(false)
              openPageSearch()
            }}
            className={moreRowClass}
          >
            <Search size={16} strokeWidth={1.5} className="shrink-0" />
            {t('search')}
          </button>

          <div className="border-t border-border mt-2">
            <SectionLabel>{t('workspace')}</SectionLabel>
            {/* The workspace's own page: the row IS the workspace (its mark
                and name), so the row's accessible name names the page it
                opens rather than repeating the raw text. Members are a
                section of that page, so no separate members row follows. */}
            {workspace && (
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false)
                  navigate('/workspace')
                }}
                aria-label={t('workspacePageAria', { name: workspace.name })}
                className={moreRowClass}
              >
                <WorkspaceMark workspace={workspace} />
                <span className="truncate flex-1">{workspace.name}</span>
              </button>
            )}
            {/* The toggle is a real button; the switch rows are its SIBLING
                region (interactive content inside a button is invalid HTML),
                hidden via the class so aria-controls stays resolvable while
                collapsed. */}
            {workspaces.length >= 2 && (
              <>
                <button
                  type="button"
                  aria-expanded={switchOpen}
                  aria-controls={switchRegionId}
                  onClick={() => setSwitchOpen(!switchOpen)}
                  className={moreRowClass}
                >
                  <ArrowLeftRight size={16} strokeWidth={1.5} className="shrink-0" />
                  <span className="truncate flex-1">{t('switchWorkspace')}</span>
                  <ChevronDown
                    size={16}
                    strokeWidth={1.5}
                    className={`shrink-0 text-text-muted transition-transform ${switchOpen ? 'rotate-180' : ''}`}
                  />
                </button>
                <div
                  id={switchRegionId}
                  role="region"
                  aria-label={t('switchWorkspace')}
                  className={switchOpen ? '' : 'hidden'}
                >
                  {workspaces.map((ws) => (
                    <button
                      key={ws.id}
                      type="button"
                      onClick={() => switchTo(ws, () => setMoreOpen(false))}
                      disabled={switchingToId !== null}
                      className={moreRowClass}
                    >
                      {ws.id === workspace?.id ? (
                        <Check size={16} className="text-primary shrink-0" />
                      ) : switchingToId === ws.id ? (
                        <Loader2 size={16} className="animate-spin shrink-0" />
                      ) : (
                        <span className="w-4 shrink-0" />
                      )}
                      <WorkspaceMark workspace={ws} />
                      <span className="truncate flex-1">{ws.name}</span>
                      <RoleBadge role={ws.user_role} />
                    </button>
                  ))}
                </div>
              </>
            )}
            {/* Closes the sheet before opening the create modal, so the modal
                is the only overlay layer (one Escape press, one dismissal). */}
            <button
              type="button"
              onClick={() => {
                setMoreOpen(false)
                setCreateWorkspaceOpen(true)
              }}
              className={moreRowClass}
            >
              <Plus size={16} className="shrink-0" />
              {createWorkspaceLabel}
            </button>
          </div>

          {anyBookmarks && (
            <div className="border-t border-border mt-2">
              <SectionLabel>{t('bookmarks')}</SectionLabel>
              {visibleBookmarks.map((b) => (
                <NavLink
                  key={b.id}
                  to={bookmarkTargetPath(b, calendarStartDay)}
                  state={bookmarkLinkState(b)}
                  className={() =>
                    `${moreRowClass} ${bookmarkIsActive(b, location, calendarStartDay) ? 'font-medium bg-surface-hover' : ''}`
                  }
                >
                  <BookmarkGlyph bookmark={b} size={16} strokeWidth={1.5} />
                  <span className="truncate flex-1">{b.name}</span>
                </NavLink>
              ))}
              <NavLink to="/bookmarks" className={moreRowClass}>
                <ListPlus size={16} strokeWidth={1.5} className="shrink-0" />
                {t('bookmarksAll')}
              </NavLink>
            </div>
          )}

          <div className="border-t border-border mt-2">
            <SectionLabel>{t('you')}</SectionLabel>
            <NavLink
              to="/settings"
              className={({ isActive }) =>
                `${moreRowClass} ${isActive ? 'font-medium bg-surface-hover' : ''}`
              }
            >
              <Settings size={16} strokeWidth={1.5} className="shrink-0" />
              {t('settings')}
            </NavLink>
            <NavLink to="/?tour=1" onClick={() => setMoreOpen(false)} className={moreRowClass}>
              <Route size={16} strokeWidth={1.5} className="shrink-0" />
              {tourLabel}
            </NavLink>
            <ThemeToggleRow />
            {/* Closes the sheet before opening the language picker, so the
                modal is the only overlay layer (one Escape press, one
                dismissal). The active language's native name is registry
                data, shown truncated so a long name cannot stretch the
                row. */}
            <button
              type="button"
              onClick={() => {
                setMoreOpen(false)
                setLangOpen(true)
              }}
              className={moreRowClass}
            >
              <Globe size={16} strokeWidth={1.5} className="shrink-0" />
              <span className="flex-1 truncate">{t('language')}</span>
              <span className="shrink-0 max-w-[96px] truncate text-text-muted">{activeLanguage?.nativeName}</span>
            </button>
            <div className="flex items-center justify-between min-h-[44px] px-4">
              <span className="flex items-center gap-3 text-sm text-text">
                <ZoomIn size={16} strokeWidth={1.5} className="shrink-0" />
                {t('disableZoom')}
              </span>
              <Switch
                checked={zoomLocked}
                onChange={() => {
                  const next = !zoomLocked
                  setZoomLocked(next)
                  setZoomDisabled(next)
                }}
                aria-label={t('disableZoom')}
              />
            </div>
            {isStandalone && (
              <button type="button" onClick={() => window.location.reload()} className={moreRowClass}>
                <RotateCw size={16} strokeWidth={1.5} className="shrink-0" />
                {t('reload')}
              </button>
            )}
          </div>

          {/* Log out is the sheet's last row, under its own divider: the
              workspace rows sit together at the top, so reaching for them
              cannot land on it. */}
          <div className="border-t border-border mt-2">
            <button
              type="button"
              onClick={() => {
                setMoreOpen(false)
                logout()
              }}
              className={moreRowClass}
            >
              <LogOut size={16} strokeWidth={1.5} className="shrink-0" />
              {t('logout')}
            </button>
          </div>
        </div>
      </BottomSheet>

      {/* Create-workspace modal (mount-per-use): the sheet's trigger row
          closes the sheet first, so this is the only overlay layer while open. */}
      {createWorkspaceOpen && (
        <CreateWorkspaceForm onClose={() => setCreateWorkspaceOpen(false)} />
      )}
      {/* Language picker modal (mount-per-use): the sheet's opener row
          closes the sheet first, so this is the only overlay layer while
          open. */}
      {langOpen && <LanguageModal onClose={() => setLangOpen(false)} />}
    </>
  )
}
