// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'

import { renderWithProviders } from '../../test/testUtils'
import type { Category } from '../../types'
import BudgetCategoryList, {
  type BudgetCategoryCardRow,
} from './BudgetCategoryList'

function makeCategory(overrides: Partial<Category> = {}): Category {
  return {
    id: 3,
    budget_id: 1,
    name: 'Groceries',
    color: null,
    icon: null,
    display_order: 0,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

function makeRow(overrides: Partial<BudgetCategoryCardRow> = {}): BudgetCategoryCardRow {
  return {
    category: makeCategory(),
    planned: '100.00',
    actual: '20.00',
    remaining: '80.00',
    scheduled: '0.00',
    scheduled_pending: '0.00',
    scheduled_count: 0,
    scheduled_pending_count: 0,
    next_scheduled: null,
    last_paid_date: null,
    status: 'onTrack',
    pct: 20,
    activityUrl: '/transactions?category=3',
    scheduledUrl: '/planned?category=3',
    scheduledOverBy: null,
    ...overrides,
  }
}

function renderList(options: { drafts?: Record<string, string>; offers?: Record<string, string> } = {}) {
  return renderWithProviders(
    <BudgetCategoryList
      groups={[{ key: 'onTrack', rows: [makeRow()] }]}
      activeCurrency="USD"
      editDrafts={options.drafts ?? {}}
      onDraftChange={() => {}}
      scheduledOffers={options.offers ?? {}}
      rowErrors={{}}
      onSavePlan={() => {}}
      onCancelEdit={() => {}}
      paceElapsed={null}
      menuActions={() => []}
      onOpenMenu={() => {}}
      archived={[]}
    />,
  )
}

describe('BudgetCategoryList', () => {
  it('rides the scheduled-offer amount on a mono tabular span inside the Use button', () => {
    renderList({ drafts: { '3:USD': '5' }, offers: { '3:USD': '42.00' } })
    const useButton = screen.getByRole('button', { name: /Use/ })
    const amountSpan = useButton.querySelector('span.font-mono.tabular-nums')
    expect(amountSpan).not.toBeNull()
    expect(amountSpan?.textContent).toBe('42.00')
  })
})
