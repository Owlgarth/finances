// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'

import { accountsApi } from '../api/client'
import type { Account } from '../types'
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
