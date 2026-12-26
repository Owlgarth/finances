// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import type { Transfer } from '../types'
import { createTestQueryClient } from '../test/testUtils'
import { useTransferFieldSave } from './useTransferFieldSave'

const { update, updateBetween } = vi.hoisted(() => ({ update: vi.fn(async () => ({})), updateBetween: vi.fn(async () => ({})) }))
vi.mock('../api/client', () => ({ transfersApi: { update, updateBetween } }))
vi.mock('../contexts/WorkspaceContext', () => ({ useWorkspace: () => ({ workspace: { id: 1 } }) }))
vi.mock('./useDomain', () => ({ useAccounts: () => ({ data: [{ id: 11, currency_code: 'USD' }] }) }))

const toMom: Transfer = {
  id: 5, workspace_id: 1, from_account_id: 11, from_account_name: 'Cash', from_currency_code: 'USD', from_amount: '9.00',
  to_account_id: null, to_account_name: 'Mom', to_currency_code: 'USD', to_amount: '9.00', counterparty: 'Mom',
  is_cross_workspace: false, other_account_id: null, locked: false,
  date: '2026-01-01', description: '', rate: null, planned_id: null, planned_name: null, created_at: '2026-01-01T00:00:00Z',
}

describe('useTransferFieldSave', () => {
  const setup = (transfer: Transfer) => {
    const client = createTestQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    return renderHook(() => useTransferFieldSave(transfer), { wrapper }).result
  }

  it('keeps the person and the missing side when another field changes', async () => {
    const result = setup(toMom)

    await act(async () => { await result.current.save({ from_amount: '12.00' }) })

    expect(update).toHaveBeenCalledWith(5, expect.objectContaining({
      from_account_id: 11, to_account_id: null, counterparty: 'Mom', from_amount: '12.00', to_amount: null,
    }))
  })

  it('sends only the changed field of a transfer between workspaces', async () => {
    const result = setup({ ...toMom, counterparty: '', is_cross_workspace: true, other_account_id: 30 })

    await act(async () => { await result.current.save({ from_amount: '12.00' }) })

    expect(updateBetween).toHaveBeenCalledWith(5, { from_amount: '12.00' })
  })
})
