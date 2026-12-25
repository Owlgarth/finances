// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '../../test/testUtils'
import type { Transaction, TransactionItem } from '../../types'
import TransactionItemsEditor from './TransactionItemsEditor'

const { listItems, replaceItems } = vi.hoisted(() => ({ listItems: vi.fn(), replaceItems: vi.fn() }))

vi.mock('../../contexts/WorkspaceContext', () => ({ useWorkspace: () => ({ workspace: { id: 1 } }) }))
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return {
    ...actual,
    transactionsApi: { ...actual.transactionsApi, listItems, replaceItems },
    budgetsApi: {
      ...actual.budgetsApi,
      listCategories: () => Promise.resolve([{ id: 3, name: 'Travel' }, { id: 5, name: 'Food' }]),
    },
    authApi: { ...actual.authApi, getPreferences: () => new Promise<never>(() => {}) },
  }
})

const TRANSACTION = { id: 77, amount: '100.00', currency_code: 'EUR', category_id: 5, category_budget_id: 2 } as Transaction

const item = (more: Partial<TransactionItem>): TransactionItem => ({
  id: 1, position: 0, name: '', quantity: '1.000', unit_price: null, line_total: null,
  category_id: null, category_name: null, is_remainder: false, ...more,
})
const REST = item({ id: 9, line_total: '100.00', is_remainder: true })

function renderWith(items: TransactionItem[]) {
  listItems.mockResolvedValue({ items, items_total: '100.00' })
  replaceItems.mockResolvedValue({ items, items_total: '100.00' })
  return renderWithProviders(<TransactionItemsEditor transaction={TRANSACTION} />)
}
const amountInput = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Amount' })

describe('TransactionItemsEditor', () => {
  beforeEach(() => vi.clearAllMocks())

  it('starts with one empty part and saves it when the field is left', async () => {
    renderWith([REST])
    fireEvent.click(await screen.findByRole('button', { name: 'Split into categories' }))
    expect(screen.queryByText('Everything else')).toBeNull()

    fireEvent.change(amountInput(), { target: { value: '40' } })
    expect(screen.getByText('Everything else')).toBeTruthy()
    expect(screen.getByText('60.00 EUR')).toBeTruthy()
    expect(replaceItems).not.toHaveBeenCalled()

    await act(async () => { fireEvent.blur(amountInput()) })
    expect(replaceItems).toHaveBeenCalledTimes(1)
    const [id, items, rest, restName] = replaceItems.mock.calls[0]
    expect([id, rest, restName]).toEqual([77, null, ''])
    // No name typed: the part is kept, named after its category.
    expect(items).toEqual([{ name: 'Food', quantity: '1', unit_price: null, line_total: '40', category_id: null }])
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Saved'))
  })

  it('does not save an unchanged split', async () => {
    renderWith([item({ name: 'Room', line_total: '40.00' }), { ...REST, line_total: '60.00' }])
    await screen.findByDisplayValue('Room')
    await act(async () => { fireEvent.blur(amountInput()) })
    expect(replaceItems).not.toHaveBeenCalled()
  })

  it('keeps the stored name and category of the rest', async () => {
    renderWith([item({ name: 'Room', line_total: '40.00' }), { ...REST, name: 'Household', category_id: 3, line_total: '60.00' }])
    fireEvent.change(await screen.findByDisplayValue('Room'), { target: { value: 'Rooms' } })
    expect(screen.getByText('Household')).toBeTruthy()
    await act(async () => { fireEvent.blur(screen.getByDisplayValue('Rooms')) })
    expect(replaceItems.mock.calls[0].slice(2)).toEqual([3, 'Household'])
  })

  it('says by how much the parts exceed the transaction, and does not save', async () => {
    renderWith([REST])
    fireEvent.click(await screen.findByRole('button', { name: 'Split into categories' }))
    fireEvent.change(amountInput(), { target: { value: '120' } })
    await act(async () => { fireEvent.blur(amountInput()) })
    expect(screen.getByRole('alert').textContent).toContain('20.00 EUR')
    expect(screen.getByRole('status').textContent).toBe('Not saved yet.')
    expect(replaceItems).not.toHaveBeenCalled()
  })

  it('saves a removed part at once', async () => {
    renderWith([item({ name: 'Room', line_total: '40.00' }), { ...REST, line_total: '60.00' }])
    await screen.findByDisplayValue('Room')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove this line' })) })
    expect(replaceItems.mock.calls[0][1]).toEqual([])
    expect(screen.getByRole('button', { name: 'Split into categories' })).toBeTruthy()
  })

  it('offers to send a failed save again', async () => {
    renderWith([REST])
    replaceItems.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(await screen.findByRole('button', { name: 'Split into categories' }))
    fireEvent.change(amountInput(), { target: { value: '40' } })
    await act(async () => { fireEvent.blur(amountInput()) })
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(replaceItems).toHaveBeenCalledTimes(2))
  })
})
