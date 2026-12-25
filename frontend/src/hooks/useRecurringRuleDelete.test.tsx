// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '../test/testUtils'
import { wsKey } from '../api/queryKeys'
import { useRecurringRuleDelete } from './useRecurringRuleDelete'

const { workspaceStub, deleteMock, familyInvalidateMock, cleanupMock, hostOnSuccess, hostOnError } = vi.hoisted(() => ({
  workspaceStub: { id: 1, name: 'Test workspace', icon: null, color: null, created_at: '2026-01-01T00:00:00Z' },
  deleteMock: vi.fn(),
  familyInvalidateMock: vi.fn(),
  cleanupMock: vi.fn(),
  hostOnSuccess: vi.fn(),
  hostOnError: vi.fn(),
}))

vi.mock('../contexts/WorkspaceContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contexts/WorkspaceContext')>()
  return {
    ...actual,
    useWorkspace: () => ({
      workspace: workspaceStub,
      workspaces: [workspaceStub],
      userRole: 'owner',
      currentMembership: null,
      isLoading: false,
      error: null,
    }),
  }
})

vi.mock('../api/queryClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/queryClient')>()
  return {
    ...actual,
    invalidateFamilyAfterDelete: familyInvalidateMock,
    deferDeleteCleanup: cleanupMock,
  }
})

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>()
  return {
    ...actual,
    recurringTransactionsApi: { ...actual.recurringTransactionsApi, delete: deleteMock },
  }
})

const DELETE_TRIGGER = 'delete rule'

function DeleteHost() {
  const del = useRecurringRuleDelete()
  return (
    <button
      type="button"
      onClick={() => del.mutate({ id: 7, deletePending: true }, { onSuccess: hostOnSuccess, onError: hostOnError })}
    >
      {DELETE_TRIGGER}
    </button>
  )
}

describe('useRecurringRuleDelete', () => {
  it('invalidates around the dying key, sweeps both affected lists, and defers the dead detail entry', async () => {
    deleteMock.mockResolvedValue(undefined)
    const { queryClient } = renderWithProviders(<DeleteHost />)
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: DELETE_TRIGGER }))
    await waitFor(() => expect(familyInvalidateMock).toHaveBeenCalledTimes(1))

    // The family refresh runs without the deleted rule's detail key, and
    // the deferred batch drops that dead entry once its host unmounts.
    expect(familyInvalidateMock).toHaveBeenCalledWith(wsKey(1, ['recurring']), [wsKey(1, ['recurring', 'detail', 7])])
    expect(cleanupMock).toHaveBeenCalledWith([wsKey(1, ['recurring', 'detail', 7])])
    // delete_pending can remove planned rows, so both lists refetch.
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: wsKey(1, ['planned']) })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: wsKey(1, ['budget-summary']) })
    expect(deleteMock).toHaveBeenCalledWith(7, true)

    // The hosts' per-call callbacks run after the hook-level ones.
    expect(familyInvalidateMock.mock.invocationCallOrder[0]).toBeLessThan(
      hostOnSuccess.mock.invocationCallOrder[0],
    )
  })

  it('runs no cache writes when the delete fails', async () => {
    deleteMock.mockRejectedValue(new Error('network down'))
    const { queryClient } = renderWithProviders(<DeleteHost />)
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: DELETE_TRIGGER }))
    await waitFor(() => expect(hostOnError).toHaveBeenCalledTimes(1))
    expect(familyInvalidateMock).not.toHaveBeenCalled()
    expect(cleanupMock).not.toHaveBeenCalled()
    expect(invalidateSpy).not.toHaveBeenCalled()
    expect(hostOnSuccess).not.toHaveBeenCalled()
  })
})
