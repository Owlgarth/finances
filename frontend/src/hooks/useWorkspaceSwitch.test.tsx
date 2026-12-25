// @vitest-environment happy-dom
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

import '../i18n'
import { queryClient } from '../api/queryClient'
import type { Workspace } from '../types'
import { useWorkspaceSwitch } from './useWorkspaceSwitch'

const { switchWorkspaceMock } = vi.hoisted(() => ({ switchWorkspaceMock: vi.fn() }))

vi.mock('../contexts/WorkspaceContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contexts/WorkspaceContext')>()
  return { ...actual, useWorkspace: () => ({ switchWorkspace: switchWorkspaceMock }) }
})

vi.mock('../contexts/AuthContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contexts/AuthContext')>()
  return { ...actual, useAuth: () => ({ user: { id: 1 } }) }
})

function makeWorkspace(id: number, name: string): Workspace {
  return { id, name, icon: null, color: null, created_at: '2026-01-01T00:00:00Z' }
}

function RouterWrapper({ children }: { children: ReactNode }) {
  return <MemoryRouter initialEntries={['/transactions/42']}>{children}</MemoryRouter>
}

describe('useWorkspaceSwitch', () => {
  beforeEach(() => {
    switchWorkspaceMock.mockReset()
  })

  afterEach(() => {
    queryClient.removeQueries()
  })

  it('treats a tap on the current workspace as a plain close', async () => {
    queryClient.setQueryData(['workspace-current'], makeWorkspace(7, 'Current'))
    const onDone = vi.fn()
    const { result } = renderHook(() => useWorkspaceSwitch(), { wrapper: RouterWrapper })
    await act(async () => {
      await result.current.switchTo(makeWorkspace(7, 'Current'), onDone)
    })
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(switchWorkspaceMock).not.toHaveBeenCalled()
  })

  it('proceeds while the cache entry is absent mid-refetch', async () => {
    switchWorkspaceMock.mockResolvedValue(undefined)
    const onDone = vi.fn()
    const { result } = renderHook(() => useWorkspaceSwitch(), { wrapper: RouterWrapper })
    // No ['workspace-current'] entry: right after a switch it is removed
    // and refetching, so the notice's Switch back button fires in exactly
    // this window. The guard must skip and switch, never no-op silently.
    await act(async () => {
      await result.current.switchTo(makeWorkspace(5, 'Previous'), onDone)
    })
    expect(switchWorkspaceMock).toHaveBeenCalledWith(5)
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('reads the current workspace from the cache at call time, not render time', async () => {
    const onDone = vi.fn()
    const { result } = renderHook(() => useWorkspaceSwitch(), { wrapper: RouterWrapper })
    // The cache entry appears only after the render that captured the
    // handler, the way the switch-back toast's closure does: a render-time
    // read would miss it and switch away from the workspace being rejoined.
    queryClient.setQueryData(['workspace-current'], makeWorkspace(9, 'Cached now'))
    await act(async () => {
      await result.current.switchTo(makeWorkspace(9, 'Cached now'), onDone)
    })
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(switchWorkspaceMock).not.toHaveBeenCalled()
  })
})
