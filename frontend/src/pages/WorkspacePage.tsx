import { Link, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { ChevronRight } from 'lucide-react'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { usePermissions } from '../hooks/usePermissions'
import { useBreakpoint } from '../hooks/useBreakpoint'
import PageHeader from '../components/layout/PageHeader'
import WorkspaceOverview from '../components/workspace/WorkspaceOverview'
import WorkspaceGeneralSection from '../components/workspace/WorkspaceGeneralSection'
import WorkspaceMembersSection from '../components/workspace/WorkspaceMembersSection'
import WorkspaceTagsSection from '../components/workspace/WorkspaceTagsSection'
import WorkspaceDangerSection from '../components/workspace/WorkspaceDangerSection'
import PendingInvitations from '../components/workspace/PendingInvitations'
import CurrenciesSettingsSection from '../components/currencies/CurrenciesSettingsSection'
import {
  WORKSPACE_SECTIONS,
  isWorkspaceSectionKey,
  type WorkspaceSectionKey,
} from '../components/workspace/workspaceSections'

/** The workspace page: one home for everything shared - overview, general
 *  appearance, currencies, tags, members and the danger zone. Personal settings
 *  never appear here (they live in Settings), which the subtitle says: this
 *  page's settings are for everyone in the workspace. Sections follow the
 *  settings page's shape: a section list on phones (each section its own
 *  view with a back affordance), a side list beside the body on wider
 *  screens. With no section selected the page opens with the overview. */
export default function WorkspacePage() {
  const { t } = useTranslation('settings')
  const { workspace } = useWorkspace()
  const { canManageCurrencies, canManageMembers } = usePermissions()
  const { isMobile } = useBreakpoint()
  const [searchParams] = useSearchParams()

  // Read-only: the URL is written only by the section Links, never from an
  // effect. An unknown (or unpermitted) key resolves per tier - the section
  // list on phones, the overview on wide screens.
  const sectionParam = searchParams.get('section')
  const permitted = (key: WorkspaceSectionKey) =>
    (key !== 'currencies' || canManageCurrencies) && (key !== 'invitations' || canManageMembers)
  const activeKey = isWorkspaceSectionKey(sectionParam) && permitted(sectionParam) ? sectionParam : null
  const shownKey: WorkspaceSectionKey | null = activeKey

  if (!workspace) return null

  const sections = WORKSPACE_SECTIONS.filter((section) => permitted(section.key))
  const sectionLabel = (key: WorkspaceSectionKey) => {
    const section = WORKSPACE_SECTIONS.find((s) => s.key === key)
    return section ? t(section.labelKey) : ''
  }

  return (
    <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
      <PageHeader
        title={isMobile && shownKey ? sectionLabel(shownKey) : t('workspacePage.title')}
        backTo={isMobile && shownKey ? '/workspace' : undefined}
        showAccountActions
      />
      {/* Whose settings these are (the workspace's, not the person's) and
          what a workspace is, said under the title like the budget page's
          definition line. */}
      <p className="text-sm text-text-muted -mt-4 mb-6">
        {t('workspaceSettings.forEveryone', { name: workspace.name })}
      </p>

      <div className="grid grid-cols-1 gap-6 sm:grid-cols-[9rem_minmax(0,1fr)] lg:grid-cols-[1fr_3fr] lg:gap-8">
        {/* The section list: the phone home surface under the overview
            (bordered card of two-line rows), the wide screen's side list
            (plain rows). Order utilities put the overview above the list on
            phones; on wide screens the grid columns decide placement. */}
        <nav
          aria-label={t('workspacePage.title')}
          className={`max-sm:order-2 max-sm:border max-sm:border-border max-sm:rounded-sm max-sm:divide-y max-sm:divide-border sm:space-y-1 ${
            isMobile && shownKey ? 'hidden' : ''
          }`}
        >
          {!isMobile && (
            <Link
              to="/workspace"
              aria-current={shownKey === null ? 'true' : undefined}
              className={`flex items-center px-3 py-2 rounded-sm text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ${
                shownKey === null ? 'bg-surface-hover text-text font-medium' : 'text-text-muted hover:text-text hover:bg-surface-hover'
              }`}
            >
              {t('workspacePage.sections.overview')}
            </Link>
          )}
          {sections.map((section) => {
            const active = section.key === shownKey
            return (
              <Link
                key={section.key}
                to={`/workspace?section=${section.key}`}
                aria-current={active ? 'true' : undefined}
                className={`flex items-center gap-3 px-3 py-3 sm:py-2 rounded-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ${
                  active ? 'bg-surface-hover text-text' : 'text-text-muted hover:text-text hover:bg-surface-hover'
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className={`block text-sm truncate ${active ? 'font-medium' : ''}`}>
                    {t(section.labelKey)}
                  </span>
                  {isMobile && (
                    <span className="block text-xs text-text-muted truncate">{t(section.summaryKey)}</span>
                  )}
                </span>
                {isMobile && <ChevronRight size={16} className="text-text-muted shrink-0" aria-hidden="true" />}
              </Link>
            )
          })}
        </nav>

        {/* The body: the overview when no section is selected, otherwise the
            one selected section (under the header with its back affordance
            on phones). */}
        <div className="min-w-0 max-sm:order-1">
          <h2 className="hidden sm:block text-sm font-medium text-text mb-3">
            {shownKey ? sectionLabel(shownKey) : t('workspacePage.sections.overview')}
          </h2>

          {!shownKey && <WorkspaceOverview />}

          {shownKey === 'general' && <WorkspaceGeneralSection />}

          {shownKey === 'currencies' && <CurrenciesSettingsSection />}

          {shownKey === 'tags' && <WorkspaceTagsSection />}

          {shownKey === 'members' && <WorkspaceMembersSection />}

          {shownKey === 'invitations' && <PendingInvitations />}

          {shownKey === 'danger' && <WorkspaceDangerSection />}
        </div>
      </div>
    </div>
  )
}
