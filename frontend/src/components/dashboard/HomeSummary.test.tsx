// @vitest-environment happy-dom
import { screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '../../test/testUtils'
import HomeSummary from './HomeSummary'

const { currentBalances, budgetSummary, getAll } = vi.hoisted(() => ({
  currentBalances: vi.fn(), budgetSummary: vi.fn(), getAll: vi.fn(),
}))

vi.mock('../../contexts/WorkspaceContext', () => ({ useWorkspace: () => ({ workspace: { id: 1, default_budget_id: 2 } }) }))
vi.mock('../../hooks/useDomain', () => ({
  useEnabledCurrencies: () => ({ data: [{ code: 'PLN' }, { code: 'EUR' }] }),
  useBudgets: () => ({ data: [{ id: 2, name: 'General', cadence: 'monthly' }], isLoading: false }),
}))
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return {
    ...actual,
    reportsApi: { ...actual.reportsApi, currentBalances, budgetSummary },
    budgetsApi: {
      ...actual.budgetsApi,
      currentPeriod: () => Promise.resolve({ id: 4, name: '', start_date: '2026-03-01', end_date: '2026-03-31' }),
    },
    plannedTransactionsApi: { ...actual.plannedTransactionsApi, getAll },
    authApi: { ...actual.authApi, getPreferences: () => new Promise<never>(() => {}) },
  }
})

const account = (currency_code: string, balance: string, exclude_from_totals = false) => ({ currency_code, balance, exclude_from_totals })

describe('HomeSummary', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    currentBalances.mockResolvedValue({
      accounts: [account('EUR', '5.00'), account('PLN', '100.10'), account('PLN', '0.20'), account('PLN', '999.00', true)],
    })
    budgetSummary.mockResolvedValue({ items: [{ planned: '300.00' }], totals: { PLN: { free_after_scheduled: '-40.00' } } })
    getAll.mockResolvedValue({ items: [{ id: 8, name: 'Rent', amount: '70.00', currency_code: 'PLN', planned_date: '2026-03-31' }] })
  })

  it('adds up the counted accounts, the primary currency first', async () => {
    renderWithProviders(<HomeSummary />)
    const link = (await screen.findByText('100.30 PLN')).closest('a')
    expect(link?.textContent).toBe('100.30 PLN5.00 EUR')
    expect(link?.getAttribute('href')).toBe('/accounts')
  })

  it('says how much of the money is already reserved', async () => {
    currentBalances.mockResolvedValue({ accounts: [account('PLN', '1000.00')], totals: {}, excluded_totals: {}, reserved_totals: { PLN: '200.00' } })
    renderWithProviders(<HomeSummary />)
    expect((await screen.findByText('200.00 reserved')).closest('a')?.textContent).toBe('1,000.00 PLN200.00 reserved ·800.00 available')
  })

  it('links what is left to the budget and the next bill to its record', async () => {
    renderWithProviders(<HomeSummary />)
    expect((await screen.findByText('-40.00 PLN')).closest('a')?.getAttribute('href')).toBe('/budgets/2')
    expect((await screen.findByText('70.00 PLN')).closest('a')?.getAttribute('href')).toBe('/planned/8')
  })

  it('leaves the budget out while it has no plan', async () => {
    budgetSummary.mockResolvedValue({ items: [], totals: {} })
    renderWithProviders(<HomeSummary />)
    await screen.findByText('100.30 PLN')
    await waitFor(() => expect(screen.queryByText('Left to spend')).toBeNull())
  })

  it('shows nothing on a workspace without accounts', async () => {
    currentBalances.mockResolvedValue({ accounts: [] })
    renderWithProviders(<HomeSummary />)
    await waitFor(() => expect(currentBalances).toHaveBeenCalled())
    expect(screen.queryByText('Money now')).toBeNull()
  })
})
