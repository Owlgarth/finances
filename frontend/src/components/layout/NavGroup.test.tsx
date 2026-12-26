// @vitest-environment happy-dom
import { fireEvent, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '../../test/testUtils'
import NavGroup from './NavGroup'

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return { ...actual, authApi: { ...actual.authApi, getPreferences: () => new Promise<never>(() => {}) } }
})

const ITEM = 'Main'

const renderGroup = (collapsed = false) =>
  renderWithProviders(
    <NavGroup id="accounts" name="Accounts" collapsed={collapsed} row={<a href="/accounts">Accounts</a>}>
      <a href="/accounts/1">{ITEM}</a>
    </NavGroup>,
  )

describe('NavGroup', () => {
  beforeEach(() => localStorage.clear())

  it('folds its rows away and remembers it', () => {
    const { unmount } = renderGroup()
    const button = screen.getByRole('button', { name: 'Show items under Accounts' })
    expect(button.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(button)
    expect(screen.queryByText('Main')).toBeNull()

    unmount()
    renderGroup()
    expect(screen.queryByText('Main')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show items under Accounts' }))
    expect(screen.getByText('Main')).toBeTruthy()
  })

  it('shows the row alone in the icon rail', () => {
    renderGroup(true)
    expect(screen.getByText('Accounts')).toBeTruthy()
    expect(screen.queryByText('Main')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
