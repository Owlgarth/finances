// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Route, Routes } from 'react-router-dom'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '../test/testUtils'
import { AccountMenuProvider } from '../components/layout/AccountMenuContext'
import type { Favorite } from '../types'
import Transactions from './Transactions'

const { createFavoriteMock, workspaceStub, ACCOUNTS, USD_ROW, TX_ROW, listPending } = vi.hoisted(() => ({
  createFavoriteMock: vi.fn(),
  workspaceStub: {
    id: 1,
    name: 'Test workspace',
    icon: null,
    color: null,
    created_at: '2026-01-01T00:00:00Z',
    default_budget_id: null,
  },
  ACCOUNTS: [
    {
      id: 5,
      workspace_id: 1,
      name: 'Cash',
      type: 'cash',
      currency_code: 'USD',
      opening_balance: '0.00',
      is_archived: false,
      is_default_for_currency: false,
      display_order: 0,
      color: null,
      icon: null,
      note: null,
      exclude_from_totals: false,
    },
  ],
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
  // The desktop SplitView - whose panel slot hosts the create panel -
  // renders only once the list has a page of rows, so the record list
  // resolves with one fixture row while the record detail and the
  // description autocomplete stay off the network (pending never settles;
  // an absent suggestion list is exactly the no-suggestions render).
  TX_ROW: {
    id: 55,
    workspace_id: 1,
    account_id: 5,
    account_name: 'Cash',
    currency_code: 'USD',
    date: '2026-12-15',
    description: 'Groceries run',
    note: null,
    tags: [],
    category_id: null,
    category_name: null,
    category_budget_id: null,
    amount: '12.00',
    type: 'expense',
    original_amount: null,
    original_currency_code: null,
    source_transaction_id: null,
    original_account_id: null,
    created_at: '2026-12-15T00:00:00Z',
    updated_at: null,
  },
  listPending: () => new Promise<never>(() => {}),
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

vi.mock('../i18n/LanguageContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../i18n/LanguageContext')>()
  return {
    ...actual,
    useLanguage: () => ({
      language: 'en',
      numberFormat: 'en',
      setLanguage: vi.fn(),
      setNumberFormat: vi.fn(),
    }),
  }
})

vi.mock('../contexts/UserPreferencesContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contexts/UserPreferencesContext')>()
  return {
    ...actual,
    useUserPreferences: () => ({ preferences: null, calendarStartDay: 7, isLoading: false }),
  }
})

vi.mock('../hooks/useWorkspaceSettings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useWorkspaceSettings')>()
  return {
    ...actual,
    useWorkspaceSettings: () => ({ data: undefined, isLoading: false }),
    useUpdateWorkspaceSettings: () => ({ mutateAsync: vi.fn(), isPending: false }),
  }
})

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>()
  return {
    ...actual,
    accountsApi: { ...actual.accountsApi, list: () => Promise.resolve(ACCOUNTS) },
    currenciesApi: { ...actual.currenciesApi, enabled: () => Promise.resolve([USD_ROW]) },
    budgetsApi: {
      ...actual.budgetsApi,
      list: () => Promise.resolve([]),
      listAllCategories: () => Promise.resolve([]),
      listCategories: () => Promise.resolve([]),
    },
    reportsApi: { ...actual.reportsApi, currentBalances: () => Promise.resolve([]) },
    tagsApi: { ...actual.tagsApi, list: () => Promise.resolve([]) },
    bookmarksApi: { ...actual.bookmarksApi, list: () => Promise.resolve([]) },
    favoritesApi: {
      ...actual.favoritesApi,
      create: createFavoriteMock,
      list: () => Promise.resolve([]),
    },
    transactionsApi: {
      ...actual.transactionsApi,
      getAll: () => Promise.resolve({ items: [TX_ROW], total: 1, page: 1, page_size: 25, total_pages: 1 }),
      get: listPending,
      getFrequentDescriptions: listPending,
    },
  }
})

const CREATED_FAVORITE: Favorite = {
  id: 91,
  name: 'Coffee',
  type: 'expense',
  description: 'Coffee',
  amount: '3.50',
  account_id: 5,
  account_name: 'Cash',
  category_id: null,
  category_name: null,
  budget_id: null,
  note: null,
  position: 0,
}

const PANEL_TITLE = 'New transaction'
const SAVE_FAVORITE_LABEL = 'Save as favorite'

beforeEach(() => {
  createFavoriteMock.mockResolvedValue(CREATED_FAVORITE)
})

describe('Transactions create panel save-as-favorite wiring', () => {
  it('snapshots the form into the favorite prompt with resolved display names and saves the snapshot', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <AccountMenuProvider>
        <Routes>
          {/* The page mounts under its real route so its URL-state reads
              (?new=transaction) come from a matched route. */}
          <Route path="/transactions" element={<Transactions />} />
        </Routes>
      </AccountMenuProvider>,
      { route: '/transactions?new=transaction' },
    )

    // The in-flow create panel opens straight from the URL state.
    const panel = await screen.findByRole('region', { name: PANEL_TITLE })
    await user.type(within(panel).getByLabelText('Description'), 'Coffee')
    await user.type(within(panel).getByLabelText('Amount'), '3.50')
    // Pick the account so the snapshot can resolve its display name from
    // the same cached list the page already subscribes to.
    await user.click(within(panel).getByRole('button', { name: 'Account' }))
    await user.click(await screen.findByRole('option', { name: 'Cash' }))

    await user.click(within(panel).getByRole('button', { name: SAVE_FAVORITE_LABEL }))

    // The prompt mounts with the snapshot: the name seeds from the
    // description, the read-only summary names account and category, and
    // the amount toggle rides the form's amount.
    const dialog = await screen.findByRole('dialog', { name: SAVE_FAVORITE_LABEL })
    expect((within(dialog).getByLabelText('Name') as HTMLInputElement).value).toBe('Coffee')
    expect(screen.getByText('Will save: Expense, Coffee, Cash, Uncategorized')).toBeTruthy()
    expect(within(dialog).getByRole('switch', { name: 'Include amount' }).getAttribute('aria-checked')).toBe('true')
    expect((within(dialog).getByLabelText('Amount') as HTMLInputElement).value).toBe('3.50')

    // Saving the snapshot creates the favorite with the exact captured
    // payload (create mode's id mapping is a no-op) and closes the prompt.
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(createFavoriteMock).toHaveBeenCalledWith({
      name: 'Coffee',
      type: 'expense',
      description: 'Coffee',
      amount: '3.50',
      account_id: 5,
      category_id: null,
      note: null,
    })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: SAVE_FAVORITE_LABEL })).toBeNull())
  })

  it('re-seeds the prompt from the live form on every open (mount-per-use)', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <AccountMenuProvider>
        <Routes>
          {/* The page mounts under its real route so its URL-state reads
              (?new=transaction) come from a matched route. */}
          <Route path="/transactions" element={<Transactions />} />
        </Routes>
      </AccountMenuProvider>,
      { route: '/transactions?new=transaction' },
    )
    const panel = await screen.findByRole('region', { name: PANEL_TITLE })
    await user.type(within(panel).getByLabelText('Description'), 'Coffee')
    await user.type(within(panel).getByLabelText('Amount'), '3.50')

    await user.click(within(panel).getByRole('button', { name: SAVE_FAVORITE_LABEL }))
    const dialog = await screen.findByRole('dialog', { name: SAVE_FAVORITE_LABEL })
    // Cancel unmounts the prompt (the snapshot state IS the open state).
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: SAVE_FAVORITE_LABEL })).toBeNull())

    // Reopening edits the description first, so the second prompt must
    // carry the NEW value, not the first open's snapshot.
    await user.type(within(panel).getByLabelText('Description'), ' beans')
    await user.click(within(panel).getByRole('button', { name: SAVE_FAVORITE_LABEL }))
    const reopened = await screen.findByRole('dialog', { name: SAVE_FAVORITE_LABEL })
    expect((within(reopened).getByLabelText('Name') as HTMLInputElement).value).toBe('Coffee beans')
  })
})
