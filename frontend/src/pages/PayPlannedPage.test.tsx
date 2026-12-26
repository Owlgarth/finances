// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'

import {
  accountsApi,
  authApi,
  budgetsApi,
  currenciesApi,
  plannedTransactionsApi,
  reportsApi,
} from '../api/client'
import type {
  Account,
  Budget,
  CurrentBalancesResponse,
  EnabledCurrencyRow,
  PlannedTransaction,
  UserPreferences,
} from '../types'
import { todayIsoDate } from '../utils/dates'
import { LanguageProvider } from '../i18n/LanguageContext'
import { UserPreferencesProvider } from '../contexts/UserPreferencesContext'
import { renderWithProviders } from '../test/testUtils'

import PayPlannedPage from './PayPlannedPage'

vi.mock('../contexts/WorkspaceContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contexts/WorkspaceContext')>()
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

vi.mock('../contexts/AuthContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contexts/AuthContext')>()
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

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>()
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

const ACCOUNT_EUR: Account = {
  ...ACCOUNT_A, id: 12, name: 'Euro card', type: 'card', currency_code: 'EUR', display_order: 1,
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

const PENDING_ITEM: PlannedTransaction = {
  id: 5,
  workspace_id: 1,
  account_id: 11,
  account_name: 'Cash',
  to_account_id: null,
  to_account_name: null,
  to_currency_code: null,
  counterparty: '',
  currency_code: 'USD',
  name: 'Rent',
  amount: '50.00',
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

describe('PayPlannedPage enter-submit', () => {
  it('submits the payment through the form, booking the seeded values', async () => {
    vi.mocked(plannedTransactionsApi.get).mockResolvedValue(PENDING_ITEM)
    vi.mocked(plannedTransactionsApi.execute).mockResolvedValue(PENDING_ITEM)

    // The page reads the item id from the route params, so it renders under
    // a matching Route element inside the harness router; the record route
    // catches the post-success handover navigation.
    renderWithProviders(
      <UserPreferencesProvider>
        <LanguageProvider>
          <Routes>
            <Route path="/planned/:id/pay" element={<PayPlannedPage />} />
            <Route path="/planned/:id" element={null} />
          </Routes>
        </LanguageProvider>
      </UserPreferencesProvider>,
      { route: '/planned/5/pay' },
    )
    await screen.findByText('Paid differently')
    await waitFor(() => expect(screen.getByLabelText(/Amount/)).toBeTruthy())

    // The implicit-submission wiring a browser needs for Enter: the fields
    // live inside a form element, and the footer primary is a submit button
    // associated with that form through its id.
    const form = screen.getByLabelText(/Amount/).closest('form')
    expect(form).not.toBeNull()
    const submitButton = screen.getByRole('button', { name: 'Mark as paid' })
    expect(submitButton.getAttribute('type')).toBe('submit')
    expect(submitButton.getAttribute('form')).toBe(form?.getAttribute('id'))

    // happy-dom does not run the browser's implicit submission (Enter in a
    // text field firing the form's default button), so the test fires the
    // submit event the browser would produce; the page's onSubmit handler
    // and the form hook run for real. The form seeds the item's own values,
    // so the payment books them as-is.
    fireEvent.submit(form as HTMLFormElement)

    await waitFor(() => expect(vi.mocked(plannedTransactionsApi.execute)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(plannedTransactionsApi.execute)).toHaveBeenCalledWith(5, {
      payment_date: PENDING_ITEM.planned_date,
      amount: '50.00',
      account_id: 11,
      category_id: null,
    })
  })
})

describe('PayPlannedPage early payment', () => {
  it('starts with today, not with the planned date still ahead', async () => {
    vi.mocked(accountsApi.list).mockResolvedValue([ACCOUNT_A])
    vi.mocked(plannedTransactionsApi.get).mockResolvedValue({ ...PENDING_ITEM, planned_date: '2999-01-31' })
    vi.mocked(plannedTransactionsApi.execute).mockResolvedValue(PENDING_ITEM)
    renderWithProviders(
      <UserPreferencesProvider>
        <LanguageProvider>
          <Routes>
            <Route path="/planned/:id/pay" element={<PayPlannedPage />} />
            <Route path="/planned/:id" element={null} />
          </Routes>
        </LanguageProvider>
      </UserPreferencesProvider>,
      { route: '/planned/5/pay' },
    )
    const amount = await screen.findByLabelText(/Amount/)
    fireEvent.submit(amount.closest('form') as HTMLFormElement)
    await waitFor(() =>
      expect(vi.mocked(plannedTransactionsApi.execute)).toHaveBeenCalledWith(5, expect.objectContaining({ payment_date: todayIsoDate() })),
    )
  })
})

describe('PayPlannedPage account in another currency', () => {
  it('asks for the amount in that currency instead of reusing the planned figure', async () => {
    vi.mocked(accountsApi.list).mockResolvedValue([ACCOUNT_A, ACCOUNT_EUR])
    vi.mocked(plannedTransactionsApi.get).mockResolvedValue(PENDING_ITEM)
    vi.mocked(plannedTransactionsApi.execute).mockResolvedValue(PENDING_ITEM)
    renderWithProviders(
      <UserPreferencesProvider>
        <LanguageProvider>
          <Routes>
            <Route path="/planned/:id/pay" element={<PayPlannedPage />} />
            <Route path="/planned/:id" element={null} />
          </Routes>
        </LanguageProvider>
      </UserPreferencesProvider>,
      { route: '/planned/5/pay' },
    )
    const amount = await screen.findByLabelText<HTMLInputElement>(/Amount/)
    const pick = async (name: RegExp) => {
      fireEvent.click(screen.getByRole('button', { name: /^Account/ }))
      fireEvent.click(await screen.findByRole('option', { name }))
    }

    await pick(/Euro card/)
    expect(amount.value).toBe('')
    expect(screen.getByRole('status').textContent).toBe('The plan is in USD. Enter what was paid in EUR.')

    // Back to the plan's currency: the planned amount returns.
    await pick(/Cash/)
    expect(amount.value).toBe('50.00')
    expect(screen.queryByRole('status')).toBeNull()

    await pick(/Euro card/)
    fireEvent.submit(amount.closest('form') as HTMLFormElement)
    expect(vi.mocked(plannedTransactionsApi.execute)).not.toHaveBeenCalled()

    fireEvent.change(amount, { target: { value: '46.10' } })
    fireEvent.submit(amount.closest('form') as HTMLFormElement)
    await waitFor(() =>
      expect(vi.mocked(plannedTransactionsApi.execute)).toHaveBeenCalledWith(5, expect.objectContaining({ amount: '46.10', account_id: 12 })),
    )
  })

  it('asks a transfer into another currency for the received amount', async () => {
    const transfer: PlannedTransaction = {
      ...PENDING_ITEM, type: 'transfer', name: 'To euros', to_account_id: 12, to_account_name: 'Euro card', to_currency_code: 'EUR',
    }
    vi.mocked(accountsApi.list).mockResolvedValue([ACCOUNT_A, ACCOUNT_EUR])
    vi.mocked(plannedTransactionsApi.get).mockResolvedValue(transfer)
    vi.mocked(plannedTransactionsApi.execute).mockResolvedValue(transfer)

    renderWithProviders(
      <UserPreferencesProvider>
        <LanguageProvider>
          <Routes>
            <Route path="/planned/:id/pay" element={<PayPlannedPage />} />
            <Route path="/planned/:id" element={null} />
          </Routes>
        </LanguageProvider>
      </UserPreferencesProvider>,
      { route: '/planned/5/pay' },
    )
    await screen.findByText('Transferred differently')
    const received = await screen.findByLabelText(/Amount received \(EUR\)/)
    const form = received.closest('form') as HTMLFormElement

    fireEvent.submit(form)
    expect(await screen.findByText('Amount is required')).toBeTruthy()
    expect(vi.mocked(plannedTransactionsApi.execute)).not.toHaveBeenCalled()

    fireEvent.change(received, { target: { value: '45' } })
    fireEvent.submit(form)
    await waitFor(() => expect(vi.mocked(plannedTransactionsApi.execute)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(plannedTransactionsApi.execute).mock.calls[0][1]).toMatchObject({ amount: '50.00', to_amount: '45' })
  })
})
