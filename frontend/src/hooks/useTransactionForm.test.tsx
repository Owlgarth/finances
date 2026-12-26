// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'

import {
  accountsApi,
  budgetsApi,
  currenciesApi,
  reportsApi,
  transactionsApi,
} from '../api/client'
import type {
  Account,
  Budget,
  CurrentBalancesResponse,
  EnabledCurrencyRow,
  Transaction,
} from '../types'
import { todayIsoDate } from '../utils/dates'
import { createTestQueryClient } from '../test/testUtils'

import { useTransactionForm } from './useTransactionForm'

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

const COPY_SOURCE: Transaction = {
  id: 33,
  workspace_id: 1,
  account_id: 11,
  account_name: 'Cash',
  currency_code: 'USD',
  date: '2026-11-01',
  description: 'Groceries',
  note: 'weekly shop',
  tags: [{ id: 3, name: 'food', color: null }],
  category_id: null,
  category_name: null,
  category_budget_id: null,
  amount: '42.00',
  type: 'expense',
  original_amount: null,
  original_currency_code: null,
  source_transaction_id: null,
  original_account_id: null,
  created_at: '2026-11-01T10:00:00Z',
  updated_at: null,
}

function emptyBalances(): CurrentBalancesResponse {
  return { accounts: [], totals: {}, excluded_totals: {}, reserved_totals: {} }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(accountsApi.list).mockResolvedValue([ACCOUNT_A])
  vi.mocked(budgetsApi.list).mockResolvedValue([BUDGET])
  vi.mocked(budgetsApi.listAllCategories).mockResolvedValue([])
  vi.mocked(budgetsApi.listCategories).mockResolvedValue([])
  vi.mocked(currenciesApi.enabled).mockResolvedValue([CURRENCY_USD])
  vi.mocked(reportsApi.currentBalances).mockResolvedValue(emptyBalances())
  vi.mocked(transactionsApi.getFrequentDescriptions).mockResolvedValue({ items: [] })
})

function renderForm(props: Partial<Parameters<typeof useTransactionForm>[0]> = {}) {
  const queryClient = createTestQueryClient()
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
  return renderHook((options: typeof props) => useTransactionForm({ open: true, ...options }), {
    initialProps: props,
    wrapper: Wrapper,
  })
}

/** Wait until the late-arriving reference lists have landed and the arrival
 *  adjust has applied its data-derived defaults. */
async function waitForSeeded(
  result: ReturnType<typeof renderForm>['result'],
): Promise<void> {
  await waitFor(() => expect(result.current.accountId).toBe(ACCOUNT_A.id))
  await waitFor(() => expect(result.current.budgetId).toBe(BUDGET.id))
  await waitFor(() => expect(result.current.currencyCode).toBe('USD'))
}

describe('useTransactionForm seeding', () => {
  it('seeds the ?date= param over today and starts clean once the lists arrive', async () => {
    const { result } = renderForm({ initialDate: '2030-03-15' })
    await waitForSeeded(result)

    expect(result.current.date).toBe('2030-03-15')
    expect(result.current.type).toBe('expense')
    // Every value the form holds was written by seeding machinery, so the
    // form must read clean - the arrival adjust re-baselines the fields it
    // fills after the snapshot.
    expect(result.current.isDirty).toBe(false)

    act(() => result.current.setDescription('Coffee'))
    expect(result.current.isDirty).toBe(true)
  })

  it('seeds a ?copy= source (prefill, tags, re-dated to today) and starts clean', async () => {
    const { result } = renderForm({ copyFrom: COPY_SOURCE })
    await waitFor(() => expect(result.current.description).toBe('Groceries'))
    await waitFor(() => expect(result.current.accountId).toBe(COPY_SOURCE.account_id))

    expect(result.current.mode).toBe('copy')
    expect(result.current.amount).toBe('42.00')
    expect(result.current.currencyCode).toBe('USD')
    expect(result.current.pendingTags).toEqual([3])
    expect(result.current.note).toBe('weekly shop')
    // A copy always starts today, never on the source's date.
    expect(result.current.date).toBe(todayIsoDate())
    expect(result.current.isDirty).toBe(false)
    expect(result.current.sessionKey).toBe('o-copy-33')
  })
})

describe('useTransactionForm session lifecycle', () => {
  it('re-seeds on a reseedNonce bump and re-arms the dirty baseline (arm latch)', async () => {
    const { result, rerender } = renderForm()
    await waitForSeeded(result)

    act(() => result.current.setDescription('draft work'))
    expect(result.current.isDirty).toBe(true)

    rerender({ reseedNonce: 1 })
    await waitFor(() => expect(result.current.description).toBe(''))
    expect(result.current.isDirty).toBe(false)

    // The fresh baseline holds: typing after the re-seed reads as user work.
    act(() => result.current.setDescription('next draft'))
    expect(result.current.isDirty).toBe(true)
  })

  it('resets submitCount at the new session after a reseedNonce bump', async () => {
    const { result, rerender } = renderForm()
    await waitForSeeded(result)

    await act(async () => {
      const outcome = await result.current.submit()
      expect(outcome.ok).toBe(false)
    })
    expect(result.current.submitCount).toBe(1)

    rerender({ reseedNonce: 1 })
    await waitFor(() => expect(result.current.submitCount).toBe(0))
  })

  it('resetForAnother bumps the reset tick, clears per-transaction fields and re-arms the baseline', async () => {
    const { result } = renderForm()
    await waitForSeeded(result)

    act(() => {
      result.current.setDescription('Coffee')
      result.current.setAmount('3.50')
      result.current.setCategoryId(99)
      result.current.setNote('with milk')
    })
    expect(result.current.isDirty).toBe(true)
    expect(result.current.resetCount).toBe(0)

    act(() => result.current.resetForAnother())

    expect(result.current.resetCount).toBe(1)
    expect(result.current.description).toBe('')
    expect(result.current.amount).toBe('')
    expect(result.current.categoryId).toBe(null)
    expect(result.current.note).toBe('')
    // The reset keeps the session's type, account, date and currency picks.
    expect(result.current.type).toBe('expense')
    expect(result.current.accountId).toBe(ACCOUNT_A.id)
    expect(result.current.date).not.toBe('')
    expect(result.current.currencyCode).toBe('USD')
    // The cleared form reads clean: the snapshot re-arms for the new
    // resetCount, not only for a new session.
    expect(result.current.isDirty).toBe(false)

    act(() => result.current.setDescription('Next one'))
    expect(result.current.isDirty).toBe(true)
  })
})
