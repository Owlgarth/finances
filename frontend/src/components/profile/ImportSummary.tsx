import { useTranslation } from 'react-i18next'
import type { ImportResult } from '../../types'

/** Record kinds in the order the summary lists them; each has a text of the same name. */
const COUNTS = [
  ['workspaces', 'imported_workspaces'],
  ['accounts', 'imported_accounts'],
  ['budgets', 'imported_budgets'],
  ['categories', 'imported_categories'],
  ['tags', 'imported_tags'],
  ['transactions', 'imported_transactions'],
  ['transfers', 'imported_transfers'],
  ['planned', 'imported_planned_transactions'],
  ['recurring', 'imported_recurring_transactions'],
  ['receipts', 'imported_receipts'],
  ['bookmarks', 'imported_bookmarks'],
  ['favorites', 'imported_favorites'],
] as const satisfies ReadonlyArray<readonly [string, keyof ImportResult]>

/** What an import restored, and what it had to leave out. */
export default function ImportSummary({ result }: { result: ImportResult }) {
  const { t } = useTranslation('settings')
  const renamed = Object.entries(result.renamed)
  const problems = result.skipped.errors.length + result.files_not_restored

  return (
    <div className="mt-4 p-4 bg-surface-hover rounded-sm border border-border text-sm space-y-3" role="status">
      <p className="font-medium text-text">{t('importSection.summaryTitle')}</p>
      <ul className="grid gap-x-6 gap-y-1 sm:grid-cols-2 text-text-muted">
        {COUNTS.map(([key, field]) => (
          <li key={key}>{t(`importSection.${key}`, { count: result[field] })}</li>
        ))}
      </ul>
      {renamed.length > 0 && (
        <p className="text-text-muted">
          {t('importSection.renamed', { list: renamed.map(([from, to]) => `${from} → ${to}`).join(', ') })}
        </p>
      )}
      {problems > 0 && (
        <div className="space-y-1 text-warning-text">
          <p className="font-medium">{t('importSection.problemsTitle')}</p>
          <ul className="list-disc pl-4 break-words">
            {result.files_not_restored > 0 && (
              <li>{t('importSection.filesNotRestored', { count: result.files_not_restored })}</li>
            )}
            {result.skipped.errors.map((error, index) => (
              <li key={index}>{error}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
