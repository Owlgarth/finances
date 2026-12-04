import { useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { ChevronRight } from 'lucide-react'
import { authApi } from '../api/client'
import { useAuth } from '../contexts/AuthContext'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { useBreakpoint } from '../hooks/useBreakpoint'
import { getApiErrorMessage } from '../utils/errors'
import { runBlobExport } from '../utils/blobExport'
import { todayIsoDate } from '../utils/dates'
import EditProfileForm from '../components/profile/EditProfileForm'
import ChangePasswordForm from '../components/profile/ChangePasswordForm'
import PreferencesForm from '../components/profile/PreferencesForm'
import WorkspaceDefaultsSection from '../components/settings/WorkspaceDefaultsSection'
import FavoritesSection from '../components/settings/FavoritesSection'
import DeleteAccountSection from '../components/profile/DeleteAccountSection'
import ResetAccountSection from '../components/profile/ResetAccountSection'
import TwoFactorSection from '../components/profile/TwoFactorSection'
import LegacyImportModal from '../components/profile/LegacyImportModal'
import PageHeader from '../components/layout/PageHeader'
import { SETTINGS_SECTIONS, isSettingsSectionKey } from '../components/profile/settingsSections'

import type { ImportResult } from '../types'
import type { SettingsSectionKey } from '../components/profile/settingsSections'

const appVersion = import.meta.env.VITE_APP_VERSION || 'dev'

/** The Data section body: export, import and the legacy import. These flows
 *  keep their explicit buttons - only preference fields autosave. */
function DataSection() {
  const { t } = useTranslation('settings')
  const [isExporting, setIsExporting] = useState(false)
  const [isImporting, setIsImporting] = useState(false)
  const [importResult, setImportResult] = useState<ImportResult | null>(null)
  const importFileRef = useRef<HTMLInputElement>(null)
  const [legacyImportOpen, setLegacyImportOpen] = useState(false)

  const handleExportData = async () => {
    setIsExporting(true)
    // No loadingMessage: this export shipped without a loading toast and
    // keeps that behavior; runBlobExport never throws.
    await runBlobExport(() => authApi.exportData(), {
      filename: `owlgarth_finances_data_export_${todayIsoDate()}.json`,
      successMessage: t('profilePage.exportSuccess'),
      errorMessage: t('profilePage.exportFailed'),
    })
    setIsExporting(false)
  }

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return

    setIsImporting(true)
    setImportResult(null)
    try {
      const text = await file.text()
      const exportData = JSON.parse(text)
      const result = await authApi.importData(exportData)
      setImportResult(result)
      toast.success(t('profilePage.importToast', { count: result.imported_workspaces }))
    } catch (error: unknown) {
      if (error instanceof SyntaxError) {
        toast.error(t('profilePage.importInvalidJson'))
      } else {
        toast.error(getApiErrorMessage(error, t('profilePage.importFailed')))
      }
    } finally {
      setIsImporting(false)
      if (importFileRef.current) {
        importFileRef.current.value = ''
      }
    }
  }

  return (
    <div className="space-y-10">
      <div>
        <h3 className="text-sm font-medium text-text mb-2">{t('importSection.title')}</h3>
        <p className="text-sm text-text-muted mb-4">
          {t('importSection.body')}
        </p>
        <input
          ref={importFileRef}
          type="file"
          accept=".json"
          onChange={handleImportFile}
          className="hidden"
        />
        <button
          type="button"
          onClick={() => importFileRef.current?.click()}
          disabled={isImporting}
          className="bg-primary text-white px-3 py-1.5 rounded-sm text-xs font-medium hover:bg-primary-hover transition-colors disabled:opacity-50"
        >
          {isImporting ? t('importSection.importing') : t('importSection.submit')}
        </button>
        {importResult && (
          <div className="mt-4 p-4 bg-surface-hover rounded-sm border border-border text-sm space-y-1">
            <p className="font-medium text-text">{t('importSection.summaryTitle')}</p>
            <p className="text-text-muted">{t('importSection.workspaces', { count: importResult.imported_workspaces })}</p>
            <p className="text-text-muted">{t('importSection.accounts', { count: importResult.imported_accounts })}</p>
            <p className="text-text-muted">{t('importSection.budgets', { count: importResult.imported_budgets })}</p>
            <p className="text-text-muted">{t('importSection.categories', { count: importResult.imported_categories })}</p>
            <p className="text-text-muted">{t('importSection.transactions', { count: importResult.imported_transactions })}</p>
            <p className="text-text-muted">{t('importSection.transfers', { count: importResult.imported_transfers })}</p>
            <p className="text-text-muted">{t('importSection.planned', { count: importResult.imported_planned_transactions })}</p>
            {Object.keys(importResult.renamed).length > 0 && (
              <p className="text-text-muted">
                {t('importSection.renamed', {
                  list: Object.entries(importResult.renamed).map(([from, to]) => `${from} → ${to}`).join(', '),
                })}
              </p>
            )}
          </div>
        )}
      </div>

      <div>
        <h3 className="text-sm font-medium text-text mb-2">{t('legacySection.title')}</h3>
        <p className="text-sm text-text-muted mb-4">
          {t('legacySection.body')}
        </p>
        <button
          type="button"
          onClick={() => setLegacyImportOpen(true)}
          className="bg-surface border border-border text-text px-3 py-1.5 rounded-sm text-xs font-medium hover:bg-surface-hover transition-colors"
        >
          {t('legacySection.open')}
        </button>
        <LegacyImportModal open={legacyImportOpen} onClose={() => setLegacyImportOpen(false)} />
      </div>

      <div>
        <h3 className="text-sm font-medium text-text mb-2">{t('exportSection.title')}</h3>
        <p className="text-sm text-text-muted mb-4">
          {t('exportSection.body')}
        </p>
        <button
          type="button"
          onClick={handleExportData}
          disabled={isExporting}
          className="bg-primary text-white px-3 py-1.5 rounded-sm text-xs font-medium hover:bg-primary-hover transition-colors disabled:opacity-50"
        >
          {isExporting ? t('exportSection.exporting') : t('exportSection.submit')}
        </button>
      </div>
    </div>
  )
}

/** The Danger zone body: reset and delete keep their explicit confirm flows. */
function DangerSection() {
  return (
    <div className="space-y-10">
      <div className="bg-warning-bg rounded-sm border border-border p-6 max-sm:p-4">
        <ResetAccountSection />
      </div>
      <div className="bg-negative-bg rounded-sm border border-border p-6 max-sm:p-4">
        <DeleteAccountSection />
      </div>
    </div>
  )
}

export default function ProfilePage() {
  const { t } = useTranslation('settings')
  const { user } = useAuth()
  const { workspace } = useWorkspace()
  const { isMobile } = useBreakpoint()
  const [searchParams] = useSearchParams()

  // Read-only: the URL is written only by the section Links, never from an
  // effect. An unknown or missing key resolves per tier - the section list
  // on phones, Profile on wide screens.
  const sectionParam = searchParams.get('section')
  const activeKey = isSettingsSectionKey(sectionParam) ? sectionParam : null
  const shownKey: SettingsSectionKey | null = isMobile ? activeKey : (activeKey ?? 'profile')

  if (!user) {
    return null
  }

  const sectionLabel = (key: SettingsSectionKey) => {
    const section = SETTINGS_SECTIONS.find((s) => s.key === key)
    return section ? t(section.labelKey) : ''
  }

  // The phone list's one-line summary: Profile and Lists summarize with the
  // user's own data, the rest with a static description.
  const phoneSummary = (section: (typeof SETTINGS_SECTIONS)[number]) => {
    if (section.key === 'profile') {
      return user.full_name ? `${user.full_name} - ${user.email}` : user.email
    }
    if (section.key === 'lists') {
      return workspace?.name || t('workspaceSelector.noWorkspace')
    }
    return t(section.summaryKey)
  }

  return (
    <div className="max-w-4xl mx-auto">
      <PageHeader
        title={isMobile && shownKey ? sectionLabel(shownKey) : t('profilePage.title')}
        backTo={isMobile && shownKey ? '/settings' : undefined}
        showAccountActions
      />
      {/* Whose settings these are (the person's, never the workspace's),
          said under the title like the budget page's definition line. */}
      <p className="text-sm text-text-muted -mt-4 mb-6">{t('profilePage.onlyForYou')}</p>

      <div className="grid grid-cols-1 gap-6 sm:grid-cols-[1fr_3fr] sm:gap-8">
        {/* The section list: the phone home surface (bordered card of
            two-line rows), the wide screen's side list (plain rows). Both are
            one nav tree; the phone-only summary and chevron ride the JS
            branch, the card chrome the max-sm classes. */}
        <nav
          aria-label={t('profilePage.title')}
          className={`max-sm:border max-sm:border-border max-sm:rounded-sm max-sm:divide-y max-sm:divide-border sm:space-y-1 ${
            isMobile && shownKey ? 'hidden' : ''
          }`}
        >
          {SETTINGS_SECTIONS.map((section) => {
            const active = section.key === shownKey
            return (
              <Link
                key={section.key}
                to={`/settings?section=${section.key}`}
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
                    <span className="block text-xs text-text-muted truncate">{phoneSummary(section)}</span>
                  )}
                </span>
                {isMobile && <ChevronRight size={16} className="text-text-muted shrink-0" aria-hidden="true" />}
              </Link>
            )
          })}
        </nav>

        {/* The section body: the whole pane on phones (one section at a
            time, under the header with its back affordance), the right
            column on wide screens. */}
        <div className={`min-w-0 ${isMobile && !shownKey ? 'hidden' : ''}`}>
          <h2 className="hidden sm:block text-sm font-medium text-text mb-3">
            {shownKey ? sectionLabel(shownKey) : ''}
          </h2>

          {shownKey === 'profile' && <EditProfileForm user={user} />}

          {shownKey === 'security' && <ChangePasswordForm />}
          {/* Recovery codes cannot be re-displayed once acknowledged: the
              2FA section stays mounted across section switches (CSS hidden,
              never the HTML attribute). */}
          <div className={shownKey === 'security' ? '' : 'hidden'}>
            <TwoFactorSection />
          </div>

          {shownKey === 'preferences' && <PreferencesForm />}

          {shownKey === 'lists' && <WorkspaceDefaultsSection />}

          {shownKey === 'favorites' && <FavoritesSection />}

          {shownKey === 'data' && <DataSection />}

          {shownKey === 'danger' && <DangerSection />}
        </div>
      </div>

      {(!isMobile || !shownKey) && (
        <p className="mt-4 font-mono text-[11px] text-text-muted">
          {t('profilePage.version', { version: appVersion })}
        </p>
      )}
    </div>
  )
}
