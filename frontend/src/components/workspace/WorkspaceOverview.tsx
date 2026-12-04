import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { workspacesApi } from '../../api/client'
import { useWorkspace } from '../../contexts/WorkspaceContext'

/**
 * The workspace overview: your role, member count, and counts of accounts
 * and budgets, each row linking to its page. Opens the workspace page
 * (the counts are enrichment, fetched separately); the members rows land
 * on the page's own Members section, the rest on their list pages.
 */
export default function WorkspaceOverview() {
  const { t } = useTranslation('settings')
  const { userRole } = useWorkspace()
  // Counts ride the ['workspaces'] family prefix: a workspace create/delete
  // drops the whole workspace-scoped cache and an update invalidates the
  // prefix, so this entry never outlives the workspace it describes. The
  // counts are enrichment, not the gate - while loading (or if the request
  // fails) the rows still render as plain links, minus their figures.
  const { data: summary, isLoading } = useQuery({
    queryKey: ['workspaces', 'current-summary'],
    queryFn: workspacesApi.currentSummary,
  })

  const roleValue = userRole
    ? t(`roles.${userRole}`, { ns: 'members', defaultValue: userRole })
    : t('workspaceSettings.roleUnknown')

  if (isLoading) {
    return (
      <div className="grid grid-cols-2 gap-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-9 bg-surface-muted rounded-sm animate-pulse" />
        ))}
      </div>
    )
  }

  // Counts are numerals, so they render in JetBrains Mono (font-mono); the
  // role row is a translated text label and stays in Geist.
  const membersTo = '/workspace?section=members'
  const rows = [
    { label: t('workspaceSettings.roleLabel'), value: roleValue, to: membersTo },
    { label: t('workspaceOverview.members'), value: summary ? summary.member_count : null, to: membersTo, mono: true },
    { label: t('workspaceOverview.accounts'), value: summary ? summary.account_count : null, to: '/accounts', mono: true },
    { label: t('workspaceOverview.budgets'), value: summary ? summary.budget_count : null, to: '/budgets', mono: true },
  ]

  return (
    <div className="grid grid-cols-2 gap-2">
      {rows.map((row) => (
        <Link
          key={row.label}
          to={row.to}
          className="flex items-center justify-between gap-2 min-w-0 px-3 py-2 rounded-sm border border-border bg-surface hover:bg-surface-hover transition-colors"
        >
          <span className="text-xs text-text-muted truncate">{row.label}</span>
          {row.value !== null && (
            <span className={`text-sm font-medium text-text truncate${row.mono ? ' font-mono' : ''}`}>
              {row.value}
            </span>
          )}
        </Link>
      ))}
    </div>
  )
}
