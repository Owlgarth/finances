// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import {
  accountsApi,
  authApi,
  budgetsApi,
  currenciesApi,
  plannedTransactionsApi,
  reportsApi,
  transfersApi,
} from '../../api/client'
import type {
  Account,
  Budget,
  CurrentBalancesResponse,
  EnabledCurrencyRow,
  PlannedTransaction,
  UserPreferences,
} from '../../types'
import { todayIsoDate } from '../../utils/dates'
import { renderWithProviders } from '../../test/testUtils'
import { LanguageProvider } from '../../i18n/LanguageContext'
import { UserPreferencesProvider } from '../../contexts/UserPreferencesContext'

import PlannedCreatePanel from './PlannedCreatePanel'

vi.mock('../../contexts/WorkspaceContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../contexts/WorkspaceContext')>()
  return {
    ...actual,
    useWorkspace: () => ({
      workspace: { id: 1, name: 'Test workspace', icon: null, color: null, created_at: '2026-01-01T00:00:00Z' },
      workspaces: [],
      currentMembership: null,
      userRole: 'member',
      isLoading: false,
      error: null,
      refetch: () => {},
      switchWorkspace: async () => {},
      createWorkspace: async () => {
        throw new Error('not mocked in this test')
      },
      deleteWorkspace: async () => {},
      updateWorkspace: async () => {
        throw new Error('not mocked in this test')
      },
    }),
  }
})

vi.mock('../../contexts/AuthContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../contexts/AuthContext')>()
  return {
    ...actual,
    useAuth: () => ({
      user: { id: 7, email: 'test@example.com', is_active: true, email_verified: true, created_at: '2026-01-01T00:00:00Z' },
      isAuthenticated: true,
      isLoading: false,
      needsReconsent: false,
      login: async () => ({}),
      register: async () => {},
      logout: () => {},
      updateUser: () => {},
      checkConsentStatus: async () => false,
      verify2FA: async () => {},
    }),
  }
})

function stubApiNamespace(name: string, ns: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(ns)) {
    out[key] =
      typeof value === 'function'
        ? vi.fn(() => Promise.reject(new Error(`${name}.${key} is not mocked by this test`)))
        : value
  }
  return out
}

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(actual)) {
    out[key] =
      value !== null && typeof value === 'object'
        ? stubApiNamespace(key, value as Record<string, unknown>)
        : value
  }
  return out
})

const ACCOUNT_A: Account = {
  id: 11,
  workspace_id: 1,
  name: 'Cash',
  type: 'cash',
  currency_code: 'USD',
  opening_balance: '0',
  is_archived: false,
  is_default_for_currency: true,
  display_order: 0,
  color: null,
  icon: null,
  note: null,
  exclude_from_totals: false,
  created_at: '2026-01-01T00:00:00Z',
}

const BUDGET: Budget = {
  id: 21,
  workspace_id: 1,
  name: 'Main budget',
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
}

const CURRENCY_USD: EnabledCurrencyRow = {
  id: 1,
  code: 'USD',
  name: 'US Dollar',
  symbol: '$',
  decimals: 2,
  is_custom: false,
  is_hidden: false,
  usage: {
    accounts: 1,
    category_budgets: 0,
    budget_currencies: 1,
    planned_transactions: 0,
    transactions: 0,
    recurring_rules: 0,
    budgets: [],
  },
}

function createdItem(name: string): PlannedTransaction {
  return {
    id: 77,
    workspace_id: 1,
    account_id: null,
    account_name: null,
    to_account_id: null,
    to_account_name: null,
    to_currency_code: null,
    counterparty: '',
    currency_code: 'USD',
    name,
    amount: '12.50',
    type: 'expense',
    category_id: null,
    category: null,
    planned_date: todayIsoDate(),
    payment_date: null,
    payment_amount: null,
    status: 'pending',
    transaction_id: null,
    transfer_id: null,
    recurring_id: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: null,
  }
}

const PREFERENCES: UserPreferences = {
  calendar_start_day: 1,
  font_family: 'sans',
  language: 'en',
  number_format: 'western',
  bookmark_visible_limit: 3,
  theme: 'system',
  start_page: 'home',
  density: 'comfortable',
  tutorial_seen: true,
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(accountsApi.list).mockResolvedValue([ACCOUNT_A])
  vi.mocked(budgetsApi.list).mockResolvedValue([BUDGET])
  vi.mocked(budgetsApi.listAllCategories).mockResolvedValue([])
  vi.mocked(budgetsApi.listCategories).mockResolvedValue([])
  vi.mocked(currenciesApi.enabled).mockResolvedValue([CURRENCY_USD])
  vi.mocked(reportsApi.currentBalances).mockResolvedValue({ accounts: [], totals: {}, excluded_totals: {}, reserved_totals: {} } satisfies CurrentBalancesResponse)
  vi.mocked(authApi.getPreferences).mockResolvedValue(PREFERENCES)
})

describe('PlannedCreatePanel enter-submit', () => {
  it('submits the create through the form and closes only on success', async () => {
    vi.mocked(plannedTransactionsApi.create).mockResolvedValue(createdItem('Groceries'))
    const onClose = vi.fn()
    const user = userEvent.setup()

    renderWithProviders(
      <UserPreferencesProvider>
        <LanguageProvider>
          <PlannedCreatePanel mode="create" copyId={null} onClose={onClose} />
        </LanguageProvider>
      </UserPreferencesProvider>,
    )
    await screen.findByText('New planned transaction')

    await user.type(screen.getByLabelText(/Name/), 'Groceries')
    await user.type(screen.getByLabelText(/Amount/), '12.50')

    // The implicit-submission wiring a browser needs for Enter: the fields
    // live inside a form element, and the footer primary is a submit button
    // associated with that form through its id.
    const form = screen.getByLabelText(/Name/).closest('form')
    expect(form).not.toBeNull()
    const addButton = screen.getByRole('button', { name: 'Add' })
    expect(addButton.getAttribute('type')).toBe('submit')
    expect(addButton.getAttribute('form')).toBe(form?.getAttribute('id'))

    // happy-dom does not run the browser's implicit submission (Enter in a
    // text field firing the form's default button), so the test fires the
    // submit event the browser would produce; the panel's onSubmit handler
    // and the form hook's validation run for real.
    fireEvent.submit(form as HTMLFormElement)

    await waitFor(() => expect(vi.mocked(plannedTransactionsApi.create)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(plannedTransactionsApi.create)).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Groceries', amount: '12.50', currency_code: 'USD', type: 'expense' }),
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    )
    // The panel leaves only after the save succeeded.
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('does not create or close when the submission fails validation', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()

    renderWithProviders(
      <UserPreferencesProvider>
        <LanguageProvider>
          <PlannedCreatePanel mode="create" copyId={null} onClose={onClose} />
        </LanguageProvider>
      </UserPreferencesProvider>,
    )
    await screen.findByText('New planned transaction')

    await user.type(screen.getByLabelText(/Name/), 'No amount')
    const form = screen.getByLabelText(/Name/).closest('form')
    fireEvent.submit(form as HTMLFormElement)

    await waitFor(() => expect(screen.getByText(/Amount is required/)).toBeTruthy())
    expect(vi.mocked(plannedTransactionsApi.create)).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('plans a transfer to a person', async () => {
    vi.mocked(plannedTransactionsApi.create).mockResolvedValue(createdItem('For Mom'))
    vi.mocked(transfersApi.people).mockResolvedValue([])
    const user = userEvent.setup()

    renderWithProviders(
      <UserPreferencesProvider>
        <LanguageProvider>
          <PlannedCreatePanel mode="create" copyId={null} onClose={vi.fn()} />
        </LanguageProvider>
      </UserPreferencesProvider>,
    )
    await screen.findByText('New planned transaction')
    await user.click(screen.getByRole('radio', { name: 'Transfer' }))
    expect(screen.queryByText('Category (optional)')).toBeNull()
    await user.type(screen.getByLabelText(/^Name/), 'For Mom')
    await user.type(screen.getByLabelText(/Amount/), '300')
    // The default account is already in From.
    const form = screen.getByLabelText(/^Name/).closest('form') as HTMLFormElement

    fireEvent.submit(form)
    expect((await screen.findByRole('alert')).textContent).toBe('Choose the account the money goes to')

    await user.click(screen.getByRole('radio', { name: 'To someone else' }))
    expect(screen.getByRole('alert').textContent).toBe('Enter who gets the money')
    await user.type(screen.getByLabelText(/To whom/), 'Mom ')
    fireEvent.submit(form)

    await waitFor(() => expect(vi.mocked(plannedTransactionsApi.create)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(plannedTransactionsApi.create).mock.calls[0][0]).toMatchObject({
      type: 'transfer', account_id: 11, to_account_id: null, counterparty: 'Mom', category_id: null,
    })
  })
})
