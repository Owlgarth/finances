// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import type { EnabledCurrencyRow, Transaction } from '../../types'
import { DESKTOP_QUERY } from '../../hooks/useBreakpoint'
import { toIsoDate } from '../../utils/dates'
import { renderWithProviders } from '../../test/testUtils'
import { LanguageProvider } from '../../i18n/LanguageContext'
import { UserPreferencesProvider } from '../../contexts/UserPreferencesContext'
import TransactionRecord from './TransactionRecord'

// The viewport tier comes from matchMedia, which happy-dom cannot emulate
// per test: back the media queries with a set the tests mutate instead.
const { mediaMatches, updateMock, currentPeriodMock, ACCOUNTS, BUDGETS, CURRENCIES, PERIOD } =
  vi.hoisted(() => ({
    mediaMatches: new Set<string>(),
    updateMock: vi.fn(),
    currentPeriodMock: vi.fn(),
    ACCOUNTS: [
      {
        id: 12,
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
    BUDGETS: [
      {
        id: 2,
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
      },
    ],
    CURRENCIES: [
      { id: 1, code: 'USD', name: 'US Dollar', symbol: '$', decimals: 2, is_custom: false, is_hidden: false },
    ],
    PERIOD: {
      id: 5,
      budget_id: 2,
      name: 'Dec 1 - Dec 31',
      start_date: '2026-12-01',
      end_date: '2026-12-31',
      is_custom: false,
    },
  }))

// Desktop viewport: the record's inline editors and their blur semantics run.
beforeEach(() => {
  mediaMatches.clear()
  mediaMatches.add(DESKTOP_QUERY)
})

vi.mock('../../hooks/useMediaQuery', () => ({
  useMediaQuery: (query: string) => mediaMatches.has(query),
}))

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

vi.mock('../../hooks/useDomain', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/useDomain')>()
  return {
    ...actual,
    useAccounts: () => ({ data: ACCOUNTS }),
    useBudgets: () => ({ data: BUDGETS }),
    useEnabledCurrencies: () => ({ data: CURRENCIES as EnabledCurrencyRow[] }),
    useCurrentBalances: () => new Map(),
    useMultiCurrency: () => false,
  }
})

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  // Never-settling stubs keep the record's secondary queries (items,
  // attachments, extraction config, summary) pending instead of firing real
  // XHRs - the tests only observe the date PUT and the period query.
  const never = () => new Promise<never>(() => {})
  return {
    ...actual,
    transactionsApi: {
      ...actual.transactionsApi,
      update: updateMock,
      listItems: never,
      listAttachments: never,
      extractionConfig: never,
    },
    budgetsApi: { ...actual.budgetsApi, currentPeriod: currentPeriodMock, listCategories: never },
    reportsApi: { ...actual.reportsApi, budgetSummary: never },
    // The language/preferences providers above the record fetch on mount;
    // keep them pending instead of firing real XHRs.
    authApi: { ...actual.authApi, getPreferences: never },
  }
})

function makeTransaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 77,
    workspace_id: 1,
    account_id: 12,
    account_name: 'Cash',
    currency_code: 'USD',
    date: '2026-12-10',
    description: 'Groceries week',
    note: null,
    tags: [],
    category_id: null,
    category_name: null,
    category_budget_id: 2,
    amount: '25.00',
    type: 'expense',
    original_amount: null,
    original_currency_code: null,
    original_account_id: null,
    source_transaction_id: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: null,
    ...overrides,
  }
}

function renderRecord(transaction: Transaction) {
  return renderWithProviders(
    <LanguageProvider>
      <UserPreferencesProvider>
        <TransactionRecord transaction={transaction} canWrite onDuplicate={() => {}} onDelete={() => {}} />
      </UserPreferencesProvider>
    </LanguageProvider>,
  )
}

const DETAILS = { description: 'Groceries week' } as const

/** Open the date row's editor from its idle display button (its name is the
 *  committed ISO date). */
async function openDateEditor(user: ReturnType<typeof userEvent.setup>, date: string) {
  await user.click(screen.getByRole('button', { name: date }))
}

beforeEach(() => {
  updateMock.mockReset()
  updateMock.mockImplementation(async () => makeTransaction())
  currentPeriodMock.mockReset()
  currentPeriodMock.mockResolvedValue(PERIOD)
})

describe('TransactionRecord date edit commit path', () => {
  it('picking a calendar date commits the PUT with the new date, nothing else changed, and the period re-derives for it', async () => {
    const user = userEvent.setup()
    const { rerender } = renderRecord(makeTransaction())
    await openDateEditor(user, '2026-12-10')
    await user.click(screen.getByRole('radio', { name: 'Other' }))
    await user.click(screen.getByRole('button', { name: /December 14th, 2026/ }))
    // Leave the editor the way a user does - click another row. The PUT
    // must already be committed by the pick itself, not by this blur.
    await user.click(screen.getByRole('button', { name: DETAILS.description }))
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1))
    expect(updateMock).toHaveBeenCalledWith(77, {
      date: '2026-12-14',
      description: 'Groceries week',
      note: null,
      type: 'expense',
      amount: '25.00',
      account_id: 12,
      currency_code: 'USD',
      category_id: null,
      original_amount: null,
      original_currency_code: null,
      original_account_id: null,
      tags: [],
    })
    // Fresh row lands (the invalidation's detail refetch): the row shows the
    // new date and the date-scoped period query re-fetches for it.
    rerender(
      <LanguageProvider>
        <UserPreferencesProvider>
          <TransactionRecord
            transaction={makeTransaction({ date: '2026-12-14' })}
            canWrite
            onDuplicate={() => {}}
            onDelete={() => {}}
          />
        </UserPreferencesProvider>
      </LanguageProvider>,
    )
    expect(screen.getByRole('button', { name: '2026-12-14' })).toBeTruthy()
    await waitFor(() => expect(currentPeriodMock).toHaveBeenCalledWith(2, '2026-12-14'))
  })

  it('a quick-pick segment commits the PUT with that date', async () => {
    const user = userEvent.setup()
    renderRecord(makeTransaction())
    await openDateEditor(user, '2026-12-10')
    await user.click(screen.getByRole('radio', { name: 'Yesterday' }))
    await user.click(screen.getByRole('button', { name: DETAILS.description }))
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1))
    const now = new Date()
    const yesterday = toIsoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
    expect((updateMock.mock.calls[0][1] as { date: string }).date).toBe(yesterday)
  })

  it('Escape cancels a date edit without saving', async () => {
    const user = userEvent.setup()
    renderRecord(makeTransaction())
    await openDateEditor(user, '2026-12-10')
    // Open the calendar, then change the mind twice: Escape closes the
    // calendar first, a second Escape cancels the whole edit.
    await user.click(screen.getByRole('radio', { name: 'Other' }))
    expect(screen.getByRole('button', { name: /December 14th, 2026/ })).toBeTruthy()
    await user.keyboard('{Escape}')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('button', { name: /December 14th, 2026/ })).toBeNull()
    expect(screen.getByRole('button', { name: '2026-12-10' })).toBeTruthy()
    expect(updateMock).not.toHaveBeenCalled()
  })

  it('a failed date save restores the previous value and surfaces the server message', async () => {
    updateMock.mockRejectedValueOnce(
      // The axios error shape getApiErrorMessage reads (isAxiosError +
      // response.data.detail) - enough for the editor's error path without
      // importing axios internals.
      Object.assign(new Error('Request failed with status code 400'), {
        isAxiosError: true,
        response: { status: 400, data: { detail: 'Date is outside the budget' } },
      }),
    )
    const user = userEvent.setup()
    renderRecord(makeTransaction())
    await openDateEditor(user, '2026-12-10')
    await user.click(screen.getByRole('radio', { name: 'Other' }))
    await user.click(screen.getByRole('button', { name: /December 14th, 2026/ }))
    const message = await screen.findByRole('alert')
    expect(message.textContent).toContain('Date is outside the budget')
    // Editor closed, the row shows the committed (old) date again.
    expect(screen.getByRole('button', { name: '2026-12-10' })).toBeTruthy()
    expect(updateMock).toHaveBeenCalledTimes(1)
  })
})
