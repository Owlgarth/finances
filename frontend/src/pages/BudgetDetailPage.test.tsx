// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '../test/testUtils'
import { AccountMenuProvider } from '../components/layout/AccountMenuContext'
import type { Category, Period } from '../types'
import BudgetDetailPage from './BudgetDetailPage'

const { budgetApi, summaryMock, workspaceStub, BUDGET, USD_ROW } = vi.hoisted(() => ({
  budgetApi: {
    get: vi.fn(),
    listPeriods: vi.fn(),
    currentPeriod: vi.fn(),
    listCategories: vi.fn(),
    listCategoryMerges: vi.fn(),
    updateCategory: vi.fn(),
  },
  summaryMock: vi.fn(),
  workspaceStub: {
    id: 1,
    name: 'Test workspace',
    icon: null,
    color: null,
    created_at: '2026-01-01T00:00:00Z',
    default_budget_id: null,
  },
  BUDGET: {
    id: 1,
    workspace_id: 1,
    name: 'Monthly budget',
    description: null,
    color: null,
    icon: null,
    is_active: true,
    display_order: 0,
    currency_codes: ['USD'],
    cadence: 'monthly',
    cadence_weeks: null,
    cadence_anchor: null,
    month_start_day: 1,
    created_at: '2026-01-01T00:00:00Z',
  },
  USD_ROW: {
    id: 1,
    code: 'USD',
    name: 'US Dollar',
    symbol: '$',
    decimals: 2,
    is_custom: false,
    usage: { accounts: 0, category_budgets: 0, budget_currencies: 0, planned_transactions: 0, transactions: 0, budgets: [] },
    is_hidden: false,
  },
}))

vi.mock('../contexts/WorkspaceContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contexts/WorkspaceContext')>()
  return {
    ...actual,
    useWorkspace: () => ({
      workspace: workspaceStub,
      workspaces: [workspaceStub],
      userRole: 'owner',
      currentMembership: null,
      isLoading: false,
      error: null,
    }),
  }
})

vi.mock('../contexts/AuthContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contexts/AuthContext')>()
  return { ...actual, useAuth: () => ({ user: { id: 1 } }) }
})

vi.mock('../hooks/useBookmarks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useBookmarks')>()
  return { ...actual, useBookmarks: () => ({ data: [] }) }
})

vi.mock('../hooks/useDomain', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useDomain')>()
  return {
    ...actual,
    useBudgets: () => ({ data: [BUDGET] }),
    useEnabledCurrencies: () => ({ data: [USD_ROW] }),
  }
})

vi.mock('../hooks/useWorkspaceSettings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useWorkspaceSettings')>()
  return {
    ...actual,
    usePinnedCategoryIds: () => ({ ready: true, pinnedIds: [], togglePin: vi.fn(), removePin: vi.fn() }),
  }
})

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>()
  return {
    ...actual,
    budgetsApi: { ...actual.budgetsApi, ...budgetApi },
    reportsApi: { ...actual.reportsApi, budgetSummary: summaryMock },
  }
})

const PERIOD: Period = { id: 101, budget_id: 1, name: 'December 2026', start_date: '2026-12-01', end_date: '2026-12-31', is_custom: false }

const BUDGET_ID = 1

function makeCategory(overrides: Partial<Category> = {}): Category {
  return {
    id: 3,
    budget_id: BUDGET_ID,
    name: 'Groceries',
    color: null,
    icon: null,
    display_order: 0,
    is_archived: false,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

const CATEGORIES = [makeCategory(), makeCategory({ id: 4, name: 'Savings' })]

const SUMMARY = {
  budget: { id: BUDGET_ID, name: 'Monthly budget' },
  period: { id: PERIOD.id, name: PERIOD.name, start_date: PERIOD.start_date, end_date: PERIOD.end_date },
  items: [],
  totals: {},
  expected_income: {},
  outside_budget: {},
}

beforeEach(() => {
  budgetApi.get.mockResolvedValue(BUDGET)
  budgetApi.listPeriods.mockResolvedValue([PERIOD])
  budgetApi.currentPeriod.mockResolvedValue(PERIOD)
  budgetApi.listCategories.mockResolvedValue(CATEGORIES)
  budgetApi.listCategoryMerges.mockResolvedValue([])
  budgetApi.updateCategory.mockResolvedValue(makeCategory())
  summaryMock.mockResolvedValue(SUMMARY)
})

async function openRenamePrompt(user: ReturnType<typeof userEvent.setup>, categoryName = 'Groceries') {
  // Both width branches render in the DOM (one hidden by CSS at any real
  // viewport), so the row menu trigger matches twice; either one drives
  // the same page state. The page re-renders while its remaining queries
  // settle, so a trigger found earlier can be a detached node by click
  // time - re-query and retry until the menu is actually open.
  for (let attempt = 0; attempt < 5; attempt++) {
    const triggers = await screen.findAllByRole('button', { name: `More actions for ${categoryName}` })
    await user.click(triggers[0])
    if (screen.queryByRole('menuitem', { name: 'Rename' })) break
  }
  await user.click(screen.getByRole('menuitem', { name: 'Rename' }))
  return await screen.findByRole('dialog', { name: 'Rename category' })
}

describe('BudgetDetailPage rename prompt', () => {
  it('associates the name field with its visible label and starts with no invalid state', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <AccountMenuProvider>
        <Routes>
          {/* The page reads its budget id from the route param, so it must
              mount under a real Route match, not a bare location. */}
          <Route path="/budgets/:id" element={<BudgetDetailPage />} />
        </Routes>
      </AccountMenuProvider>,
      { route: `/budgets/${BUDGET_ID}` },
    )
    const dialog = await openRenamePrompt(user)
    const input = within(dialog).getByLabelText(/^Name/)
    // The label associates through htmlFor (siblings, not nesting).
    expect(document.querySelector('label[for="category-rename-name"]')).not.toBeNull()
    expect(input.getAttribute('aria-invalid')).toBeNull()
    expect(input.getAttribute('aria-describedby')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('seeds the draft from the stored name and holds Save while nothing changed', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <AccountMenuProvider>
        <Routes>
          {/* The page reads its budget id from the route param, so it must
              mount under a real Route match, not a bare location. */}
          <Route path="/budgets/:id" element={<BudgetDetailPage />} />
        </Routes>
      </AccountMenuProvider>,
      { route: `/budgets/${BUDGET_ID}` },
    )
    const dialog = await openRenamePrompt(user)
    const input = within(dialog).getByLabelText(/^Name/) as HTMLInputElement
    expect(input.value).toBe('Groceries')
    const save = within(dialog).getByRole('button', { name: 'Rename' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    // The stored name is already stripped and the server treats a
    // case-only change as a real rename, so the compare is exact on the
    // trimmed draft: surrounding whitespace still counts as unchanged.
    await user.type(input, ' ')
    expect(save.disabled).toBe(true)
    await user.clear(input)
    await user.type(input, 'Food')
    expect(save.disabled).toBe(false)
  })

  it('renames through the pinned footer submit, associated with the form by id', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <AccountMenuProvider>
        <Routes>
          {/* The page reads its budget id from the route param, so it must
              mount under a real Route match, not a bare location. */}
          <Route path="/budgets/:id" element={<BudgetDetailPage />} />
        </Routes>
      </AccountMenuProvider>,
      { route: `/budgets/${BUDGET_ID}` },
    )
    const dialog = await openRenamePrompt(user)
    const input = within(dialog).getByLabelText(/^Name/)
    const save = within(dialog).getByRole('button', { name: 'Rename' }) as HTMLButtonElement
    // The footer slot renders outside the <form>, so the submit button
    // associates through the form attribute - it must name the form that
    // wraps the field, or Enter/click would submit nothing.
    const formId = save.getAttribute('form')
    expect(formId).not.toBeNull()
    const form = document.getElementById(formId!)
    expect(form).not.toBeNull()
    expect(form!.tagName).toBe('FORM')
    expect(form!.contains(input)).toBe(true)
    await user.clear(input)
    await user.type(input, 'Food')
    await user.click(save)
    expect(budgetApi.updateCategory).toHaveBeenCalledWith(BUDGET_ID, 3, { name: 'Food', icon: null, color: null })
    // Success closes the prompt (the caller owns the aftermath).
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Rename category' })).toBeNull())
  })

  it('routes the server\u2019s failure into the field: invalid state, described-by alert, focus back', async () => {
    budgetApi.updateCategory.mockRejectedValue(
      Object.assign(new Error('Request failed'), {
        isAxiosError: true,
        response: { status: 400, data: { detail: 'That name is already used in this budget' } },
      }),
    )
    const user = userEvent.setup()
    renderWithProviders(
      <AccountMenuProvider>
        <Routes>
          {/* The page reads its budget id from the route param, so it must
              mount under a real Route match, not a bare location. */}
          <Route path="/budgets/:id" element={<BudgetDetailPage />} />
        </Routes>
      </AccountMenuProvider>,
      { route: `/budgets/${BUDGET_ID}` },
    )
    const dialog = await openRenamePrompt(user)
    const input = within(dialog).getByLabelText(/^Name/)
    await user.clear(input)
    await user.type(input, 'Food')
    await user.click(within(dialog).getByRole('button', { name: 'Rename' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('That name is already used in this budget')
    expect(alert.id).toBe('category-rename-error')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toBe('category-rename-error')
    // One field, so the error display returns focus to it.
    expect(document.activeElement).toBe(input)
    // The prompt stays open so the target name can be changed.
    expect(screen.getByRole('dialog', { name: 'Rename category' })).toBeTruthy()
  })
})

describe('BudgetDetailPage ledger footer', () => {
  it('caps the scheduled footer label so it wraps, and keeps the row-level Scheduled spans single-line', async () => {
    // A period with scheduled money in both rows: the footer's "free
    // after scheduled" sentence renders under the scheduled total, both
    // rows grow a "to pay" line, and Savings' pending money exceeding
    // its remaining plan renders the "Over by" chip. The scrollbar
    // defect lived in the footer sentence: nowrap, its full length set
    // the Scheduled column's width floor.
    summaryMock.mockResolvedValue({
      ...SUMMARY,
      items: [
        {
          category_id: 3,
          category_name: 'Groceries',
          currency_code: 'USD',
          planned: '200.00',
          actual: '80.00',
          remaining: '120.00',
          scheduled: '150.00',
          scheduled_pending: '40.00',
          scheduled_count: 2,
          scheduled_pending_count: 1,
          next_scheduled: null,
          last_paid_date: null,
        },
        {
          category_id: 4,
          category_name: 'Savings',
          currency_code: 'USD',
          planned: '100.00',
          actual: '110.00',
          remaining: '-10.00',
          scheduled: '5.00',
          scheduled_pending: '5.00',
          scheduled_count: 1,
          scheduled_pending_count: 1,
          next_scheduled: null,
          last_paid_date: null,
        },
      ],
    })
    renderWithProviders(
      <AccountMenuProvider>
        <Routes>
          {/* The page reads its budget id from the route param, so it must
              mount under a real Route match, not a bare location. */}
          <Route path="/budgets/:id" element={<BudgetDetailPage />} />
        </Routes>
      </AccountMenuProvider>,
      { route: `/budgets/${BUDGET_ID}` },
    )
    // Wait for the settled figures first, then walk to the table from
    // the label: the page's loading gates replace the table subtree when
    // the summary lands, so a table reference captured earlier can be a
    // detached node (re-query after waiting - the harness convention).
    const label = await screen.findByText('Free after scheduled payments 65.00')
    const table = label.closest('table') as HTMLTableElement
    expect(table).not.toBeNull()
    // The footer label loses its nowrap and gains a width cap, so its
    // length no longer sets the Scheduled column's floor; the scheduled
    // total stays stacked above it (sibling order pins amount-on-top).
    const labelClasses = label.className.split(/\s+/)
    expect(labelClasses).not.toContain('whitespace-nowrap')
    expect(labelClasses.some((cls) => cls.startsWith('max-w-'))).toBe(true)
    expect(label.previousElementSibling?.textContent).toBe('155.00')
    // The row-level spans stay one-line sentences: both "to pay" lines
    // and the "Over by" chip keep nowrap - they are short and were never
    // the column's width problem.
    const toPaySpans = within(table).getAllByText(/ to pay/)
    expect(toPaySpans).toHaveLength(2)
    for (const span of toPaySpans) {
      expect(span.className.split(/\s+/)).toContain('whitespace-nowrap')
    }
    expect(within(table).getByText('Over by 15.00').className.split(/\s+/)).toContain('whitespace-nowrap')
  })
})
