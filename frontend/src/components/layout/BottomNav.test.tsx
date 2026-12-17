// @vitest-environment happy-dom
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '../../test/testUtils'
import { useOverlay } from '../../hooks/useOverlay'
import BottomNav from './BottomNav'

const { userStub, workspaceStub } = vi.hoisted(() => ({
  userStub: { id: 1 },
  workspaceStub: { id: 1, name: 'Test workspace', icon: null, color: null, created_at: '2026-01-01T00:00:00Z' },
}))

vi.mock('../../contexts/WorkspaceContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../contexts/WorkspaceContext')>()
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

vi.mock('../../contexts/AuthContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../contexts/AuthContext')>()
  return { ...actual, useAuth: () => ({ user: userStub }) }
})

// Keep the nav's data queries off the network: pending (never-settling)
// stubs leave every query in its pending state, which is all the nav
// renders from (no favorites, no receipt count, extraction unconfirmed).
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  const pending = () => new Promise<never>(() => {})
  return {
    ...actual,
    favoritesApi: { ...actual.favoritesApi, list: pending },
    receiptsApi: { ...actual.receiptsApi, list: pending },
    transactionsApi: { ...actual.transactionsApi, extractionConfig: pending },
  }
})

const OPEN_LABEL = 'open overlay'
const PANEL_TEXT = 'overlay panel'

function OverlayToggle() {
  const [open, setOpen] = useState(false)
  const panelRef = useOverlay(open, () => setOpen(false))
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        {OPEN_LABEL}
      </button>
      {open && (
        <div ref={panelRef} tabIndex={-1}>
          {PANEL_TEXT}
        </div>
      )}
    </>
  )
}

describe('BottomNav', () => {
  it('hides under an open overlay and comes back when it closes', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <>
        <OverlayToggle />
        <BottomNav />
      </>,
    )
    // Content assertions first: an empty nav would pass every visibility
    // check vacuously.
    expect(screen.getByRole('link', { name: 'Home' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add record' })).toBeTruthy()
    const nav = screen.getByRole('navigation')
    expect(nav.className).not.toContain('invisible')
    await user.click(screen.getByRole('button', { name: OPEN_LABEL }))
    expect(nav.className).toContain('invisible')
    // visibility-based hiding keeps the nav mounted, so its state and the
    // long-press timer survive an open modal or sheet.
    expect(screen.getByRole('navigation')).toBe(nav)
    await user.keyboard('{Escape}')
    expect(nav.className).not.toContain('invisible')
  })
})
