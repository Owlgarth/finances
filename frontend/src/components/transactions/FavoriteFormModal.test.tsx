// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '../../test/testUtils'
import type { Favorite } from '../../types'
import FavoriteFormModal from './FavoriteFormModal'

// The fresh flags gate the archived-reference mapping: only once this
// mount's fetch has settled with success may an unresolvable id be cleared.
const { freshState, ACCOUNTS, CATEGORIES, updateMock } = vi.hoisted(() => ({
  freshState: { accounts: true, categories: true },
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
  CATEGORIES: [
    { id: 8, budget_id: 2, name: 'Fun', color: null, icon: null, display_order: 0, is_archived: false, created_at: '2026-01-01T00:00:00Z' },
  ],
  updateMock: vi.fn(),
}))

vi.mock('../../hooks/useDomain', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/useDomain')>()
  return {
    ...actual,
    useAccounts: () => ({
      data: ACCOUNTS,
      isSuccess: freshState.accounts,
      isFetchedAfterMount: freshState.accounts,
    }),
    useWorkspaceCategories: () => ({
      data: CATEGORIES,
      isSuccess: freshState.categories,
      isFetchedAfterMount: freshState.categories,
    }),
  }
})

vi.mock('../../hooks/useFavorites', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/useFavorites')>()
  return {
    ...actual,
    useUpdateFavorite: () => ({ mutate: updateMock, isPending: false }),
    useCreateFavorite: () => ({ mutate: vi.fn(), isPending: false }),
  }
})

function makeFavorite(overrides: Partial<Favorite> = {}): Favorite {
  return {
    id: 31,
    name: 'Coffee fav',
    type: 'expense',
    description: 'Coffee',
    amount: '12.50',
    account_id: 11,
    account_name: 'Old account',
    category_id: 9,
    category_name: 'Old category',
    budget_id: null,
    note: null,
    position: 0,
    ...overrides,
  }
}

beforeEach(() => {
  freshState.accounts = true
  freshState.categories = true
  updateMock.mockClear()
})

describe('FavoriteFormModal archived-reference mapping', () => {
  it('clears references the fresh active lists cannot resolve, and shows the sentinel labels', async () => {
    const user = userEvent.setup()
    renderWithProviders(<FavoriteFormModal favorite={makeFavorite()} onClose={() => {}} />)
    // The stored account and category were archived since the favorite was
    // made: the selects show the sentinel labels instead of a blank
    // no-match trigger.
    expect(screen.getByRole('button', { name: 'Account' }).textContent).toContain('No account')
    expect(screen.getByRole('button', { name: 'Category' }).textContent).toContain('Uncategorized')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(updateMock).toHaveBeenCalledTimes(1)
    const { id, data } = updateMock.mock.calls[0][0] as { id: number; data: Record<string, unknown> }
    expect(id).toBe(31)
    expect(data.account_id).toBeNull()
    expect(data.category_id).toBeNull()
    // Everything else saves as stored.
    expect(data).toMatchObject({ name: 'Coffee fav', description: 'Coffee', amount: '12.50', note: null })
  })

  it('sends the stored ids unchanged while the fresh proof is missing', async () => {
    freshState.accounts = false
    freshState.categories = false
    const user = userEvent.setup()
    renderWithProviders(<FavoriteFormModal favorite={makeFavorite()} onClose={() => {}} />)
    // Absence is not yet knowable, so nothing claims the sentinel either.
    expect(screen.getByRole('button', { name: 'Account' }).textContent).not.toContain('No account')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    const { data } = updateMock.mock.calls[0][0] as { data: Record<string, unknown> }
    expect(data.account_id).toBe(11)
    expect(data.category_id).toBe(9)
  })

  it('keeps references the fresh lists still resolve', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <FavoriteFormModal favorite={makeFavorite({ account_id: 12, category_id: 8 })} onClose={() => {}} />,
    )
    expect(screen.getByRole('button', { name: 'Account' }).textContent).toContain('Cash')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    const { data } = updateMock.mock.calls[0][0] as { data: Record<string, unknown> }
    expect(data.account_id).toBe(12)
    expect(data.category_id).toBe(8)
  })

  it('seeds every field from the stored favorite, amount toggle included', () => {
    renderWithProviders(<FavoriteFormModal favorite={makeFavorite()} onClose={() => {}} />)
    const name = screen.getByLabelText('Name') as HTMLInputElement
    expect(name.value).toBe('Coffee fav')
    expect((screen.getByLabelText('Description') as HTMLInputElement).value).toBe('Coffee')
    expect(screen.getByRole('switch', { name: 'Include amount' }).getAttribute('aria-checked')).toBe('true')
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('12.50')
  })
})
