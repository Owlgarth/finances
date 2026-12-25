// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import ImportSummary from './ImportSummary'
import { renderWithProviders } from '../../test/testUtils'
import type { ImportResult } from '../../types'

const RESULT: ImportResult = {
  imported_workspaces: 1,
  imported_accounts: 2,
  imported_budgets: 1,
  imported_categories: 4,
  imported_tags: 0,
  imported_transactions: 120,
  imported_transfers: 3,
  imported_planned_transactions: 5,
  imported_recurring_transactions: 6,
  imported_receipts: 0,
  imported_bookmarks: 0,
  imported_favorites: 7,
  files_not_restored: 0,
  skipped: { workspaces: [], errors: [] },
  renamed: {},
}

describe('ImportSummary', () => {
  it('lists every kind of record and no problems for a clean import', () => {
    const view = renderWithProviders(<ImportSummary result={RESULT} />)

    expect(view.container.textContent).toContain('Transactions: 120')
    expect(view.container.textContent).toContain('Recurring payments: 6')
    expect(view.container.textContent).toContain('Favorites: 7')
    expect(view.container.textContent).not.toContain('Not everything could be restored')
  })

  it('names the rows and files that did not come back', () => {
    const view = renderWithProviders(
      <ImportSummary
        result={{ ...RESULT, files_not_restored: 2, skipped: { workspaces: [], errors: ['Home: tag missing name'] } }}
      />,
    )

    expect(view.container.textContent).toContain('Not everything could be restored')
    expect(view.container.textContent).toContain('2 photos or files are missing')
    expect(view.container.textContent).toContain('Home: tag missing name')
  })
})
