// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'

import { accountsApi, transfersApi } from '../api/client'
import type { Account, Transfer } from '../types'
import { createTestQueryClient } from '../test/testUtils'

import { useTransferForm } from './useTransferForm'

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

const LAST_PAIR_KEY = 'owlgarth-last-transfer-pair'

function makeAccount(id: number, name: string, order: number): Account {
  return {
    id,
    workspace_id: 1,
    name,
    type: 'cash',
    currency_code: 'USD',
    opening_balance: '0',
    is_archived: false,
    is_default_for_currency: false,
    display_order: order,
    color: null,
    icon: null,
    note: null,
    exclude_from_totals: false,
    created_at: '2026-01-01T00:00:00Z',
  }
}

const ACCOUNT_A = makeAccount(11, 'Cash', 0)
const ACCOUNT_B = makeAccount(12, 'Bank', 1)

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  vi.mocked(accountsApi.list).mockResolvedValue([ACCOUNT_A, ACCOUNT_B])
})

function renderForm(props: Partial<Parameters<typeof useTransferForm>[0]> = {}) {
  const queryClient = createTestQueryClient()
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
  return renderHook((options: typeof props) => useTransferForm({ open: true, ...options }), {
    initialProps: props,
    wrapper: Wrapper,
  })
}

describe('useTransferForm seeding', () => {
  it('seeds the ?date= param over today and starts clean once the pair derives', async () => {
    const { result } = renderForm({ initialDate: '2030-03-15' })
    // Two accounts and no stored pair: the default pair is the auto-fill.
    await waitFor(() => expect(result.current.fromId).toBe(ACCOUNT_A.id))
    expect(result.current.toId).toBe(ACCOUNT_B.id)
    expect(result.current.date).toBe('2030-03-15')
    // The pair fill is machinery, not user work: the arrival adjust
    // re-baselines it, so the untouched form reads clean.
    expect(result.current.isDirty).toBe(false)

    act(() => result.current.setDescription('Rent split'))
    expect(result.current.isDirty).toBe(true)
  })

  it('prefers a stored last-used pair whose ends still exist', async () => {
    localStorage.setItem(LAST_PAIR_KEY, '12,11')
    const { result } = renderForm()
    await waitFor(() => expect(result.current.fromId).toBe(12))
    expect(result.current.toId).toBe(11)
    expect(result.current.isDirty).toBe(false)
  })

  it('falls back to the two-account auto-fill when the stored pair is gone', async () => {
    localStorage.setItem(LAST_PAIR_KEY, '99,98')
    const { result } = renderForm()
    await waitFor(() => expect(result.current.fromId).toBe(ACCOUNT_A.id))
    expect(result.current.toId).toBe(ACCOUNT_B.id)
    expect(result.current.isDirty).toBe(false)
  })
})

describe('useTransferForm session lifecycle', () => {
  it('re-seeds on a reseedNonce bump and re-arms the dirty baseline (arm latch)', async () => {
    const { result, rerender } = renderForm()
    await waitFor(() => expect(result.current.fromId).toBe(ACCOUNT_A.id))

    act(() => {
      result.current.setFromAmount('40')
      result.current.setDescription('Cash move')
    })
    expect(result.current.isDirty).toBe(true)

    rerender({ reseedNonce: 1 })
    await waitFor(() => expect(result.current.fromAmount).toBe(''))
    expect(result.current.description).toBe('')
    expect(result.current.isDirty).toBe(false)

    act(() => result.current.setFromAmount('5'))
    expect(result.current.isDirty).toBe(true)
  })

  it('resetForAnother bumps the reset tick, clears the moved fields and re-derives the pair', async () => {
    localStorage.setItem(LAST_PAIR_KEY, '11,12')
    const { result } = renderForm()
    await waitFor(() => expect(result.current.fromId).toBe(11))

    act(() => {
      result.current.setFromAmount('40')
      result.current.setToAmount('35')
      result.current.setDescription('Cash move')
    })
    expect(result.current.isDirty).toBe(true)
    expect(result.current.resetCount).toBe(0)
    const dateBeforeReset = result.current.date

    act(() => result.current.resetForAnother())

    expect(result.current.resetCount).toBe(1)
    expect(result.current.fromAmount).toBe('')
    expect(result.current.toAmount).toBe('')
    expect(result.current.description).toBe('')
    // The just-saved pair (the stored last-used one) is the next default,
    // and the date stays - the shared row owns it on the host page.
    expect(result.current.fromId).toBe(11)
    expect(result.current.toId).toBe(12)
    expect(result.current.date).toBe(dateBeforeReset)
    expect(result.current.isDirty).toBe(false)

    act(() => result.current.setFromAmount('5'))
    expect(result.current.isDirty).toBe(true)
  })
})

describe('useTransferForm with a person', () => {
  const saved = { id: 1 } as Transfer

  it.each([
    ['sent', { from_account_id: 11, to_account_id: null }],
    ['received', { from_account_id: null, to_account_id: 12 }],
  ] as const)('saves money %s with one account and the name', async (kind, sides) => {
    vi.mocked(transfersApi.create).mockResolvedValue(saved)
    const { result } = renderForm({ validationToasts: false })
    await waitFor(() => expect(result.current.fromId).toBe(11))

    act(() => {
      result.current.setKind(kind)
      result.current.setPerson('  Mom ')
      result.current.setFromAmount('40')
    })
    await act(async () => expect(await result.current.submit()).toEqual({ ok: true }))

    expect(transfersApi.create).toHaveBeenCalledWith(
      expect.objectContaining({ ...sides, counterparty: 'Mom', from_amount: '40', to_amount: null }),
    )
    // The last pair of own accounts stays the default of the next transfer.
    expect(localStorage.getItem(LAST_PAIR_KEY)).toBeNull()
  })

  it('asks for the name and does not save without it', async () => {
    const { result } = renderForm({ validationToasts: false })
    await waitFor(() => expect(result.current.fromId).toBe(11))

    act(() => {
      result.current.setKind('sent')
      result.current.setFromAmount('40')
    })

    expect(result.current.errors).toEqual({ person: 'Enter who gets the money' })
    await act(async () => expect(await result.current.submit()).toEqual({ ok: false }))
    expect(transfersApi.create).not.toHaveBeenCalled()
  })

  it('repeats a transfer to a person with the kind and the name', async () => {
    const repeatFrom = {
      id: 5, workspace_id: 1, from_account_id: 11, from_account_name: 'Cash', from_currency_code: 'USD', from_amount: '9.00',
      to_account_id: null, to_account_name: 'Mom', to_currency_code: 'USD', to_amount: '9.00', counterparty: 'Mom',
      is_cross_workspace: false, other_account_id: null, locked: false,
      date: '2026-01-01', description: '', rate: null, planned_id: null, planned_name: null, created_at: '2026-01-01T00:00:00Z',
    } satisfies Transfer
    const { result } = renderForm({ repeatFrom })

    await waitFor(() => expect(result.current.kind).toBe('sent'))
    expect([result.current.person, result.current.fromAmount, result.current.isDirty]).toEqual(['Mom', '', false])
  })
})

describe('useTransferForm to another workspace', () => {
  const FAMILY = { account_id: 30, account_name: 'Shared', currency_code: 'EUR', workspace_id: 2, workspace_name: 'Family' }

  it('offers the kind only when there is somewhere to send to', async () => {
    const { result } = renderForm()
    await waitFor(() => expect(result.current.fromId).toBe(11))
    expect(result.current.kinds).toEqual(['own', 'sent', 'received'])

    vi.mocked(transfersApi.destinations).mockResolvedValue([FAMILY])
    const { result: withFamily } = renderForm()
    await waitFor(() => expect(withFamily.current.kinds).toEqual(['own', 'sent', 'received', 'workspace']))
  })

  it('needs both amounts for two currencies and saves through its own endpoint', async () => {
    vi.mocked(transfersApi.destinations).mockResolvedValue([FAMILY])
    vi.mocked(transfersApi.createBetween).mockResolvedValue({ id: 1 } as Transfer)
    const { result } = renderForm({ validationToasts: false })
    await waitFor(() => expect(result.current.destinations).toHaveLength(1))

    act(() => {
      result.current.setKind('workspace')
      result.current.setFromAmount('40')
    })
    expect(result.current.errors).toEqual({ to: 'Choose an account' })
    act(() => result.current.setOtherId(30))
    expect(Object.keys(result.current.errors)).toEqual(['toAmount'])
    act(() => result.current.setToAmount('36'))
    await act(async () => expect(await result.current.submit()).toEqual({ ok: true }))

    expect(transfersApi.createBetween).toHaveBeenCalledWith(
      expect.objectContaining({ from_account_id: 11, to_account_id: 30, from_amount: '40', to_amount: '36' }),
    )
    expect(transfersApi.create).not.toHaveBeenCalled()
  })
})
