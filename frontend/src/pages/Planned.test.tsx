// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'

import {
  accountsApi,
  authApi,
  bookmarksApi,
  budgetsApi,
  currenciesApi,
  plannedTransactionsApi,
  recurringTransactionsApi,
  reportsApi,
  workspaceSettingsApi,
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
import { renderWithProviders } from '../test/testUtils'
import { LanguageProvider } from '../i18n/LanguageContext'
import { UserPreferencesProvider } from '../contexts/UserPreferencesContext'
import { AccountMenuProvider } from '../components/layout/AccountMenuContext'

import Planned from './Planned'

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
  // Dated today so the panel reconcile (list-filter match) keeps it.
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
  vi.mocked(bookmarksApi.list).mockResolvedValue([])
  vi.mocked(recurringTransactionsApi.getAll).mockResolvedValue([])
  vi.mocked(plannedTransactionsApi.getAll).mockResolvedValue({
    items: [PENDING_ITEM],
    total: 1,
    page: 1,
    page_size: 50,
    total_pages: 1,
  })
  vi.mocked(plannedTransactionsApi.get).mockResolvedValue(PENDING_ITEM)
  // Workspace settings stay unresolved: the page's known-gate rule opens the
  // content with the built-in defaults, which a pending item dated today
  // matches.
  vi.mocked(workspaceSettingsApi.get).mockRejectedValue(new Error('settings not mocked'))
})

describe('Planned pay panel enter-submit', () => {
  it('submits the panel pay body through its form on the pay path', async () => {
    vi.mocked(plannedTransactionsApi.execute).mockResolvedValue(PENDING_ITEM)

    renderWithProviders(
      <UserPreferencesProvider>
        <AccountMenuProvider>
          <LanguageProvider>
            <Planned />
          </LanguageProvider>
        </AccountMenuProvider>
      </UserPreferencesProvider>,
      { route: '/planned/5/pay' },
    )

    // The pay form owns the panel slot on the pay path (desktop panel tier).
    await screen.findByText('Paid differently')
    await waitFor(() => expect(screen.getByLabelText(/Amount/)).toBeTruthy())

    // The implicit-submission wiring a browser needs for Enter: the fields
    // live inside a form element whose submit button is its default button
    // (in the body's action row, so inside the form itself here).
    const form = screen.getByLabelText(/Amount/).closest('form')
    expect(form).not.toBeNull()
    // The list rows carry their own pay buttons; the form's default button
    // is queried inside the panel body's form.
    const submitButton = within(form as HTMLElement).getByRole('button', { name: 'Mark as paid' })
    expect(submitButton.getAttribute('type')).toBe('submit')
    expect(submitButton.closest('form')).toBe(form)

    // happy-dom does not run the browser's implicit submission (Enter in a
    // text field firing the form's default button), so the test fires the
    // submit event the browser would produce; the panel body's onSubmit
    // handler and the form hook run for real. The form seeds the item's own
    // values, so the payment books them as-is.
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
