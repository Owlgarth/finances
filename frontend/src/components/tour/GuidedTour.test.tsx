// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { useLocation, useNavigate } from 'react-router-dom'
import { authApi } from '../../api/client'
import { useOverlayActive } from '../../hooks/useOverlay'
import { renderWithProviders } from '../../test/testUtils'
import type { UserPreferences } from '../../types'
import GuidedTour from './GuidedTour'

let canWrite = true
let preferences: UserPreferences | null = null
vi.mock('../../hooks/usePermissions', () => ({ usePermissions: () => ({ canWrite }) }))
vi.mock('../../contexts/WorkspaceContext', () => ({ useWorkspace: () => ({ workspace: { id: 1, name: 'Home' } }) }))
vi.mock('../../contexts/UserPreferencesContext', () => ({ useUserPreferences: () => ({ preferences }) }))
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return { ...actual, authApi: { ...actual.authApi, updatePreferences: vi.fn() } }
})

const PREFERENCES: UserPreferences = {
  calendar_start_day: 1,
  font_family: 'geist',
  language: 'en',
  number_format: 'en-US',
  bookmark_visible_limit: 5,
  theme: 'system',
  start_page: 'home',
  density: 'comfortable',
  tutorial_seen: false,
}

const DATES = 'set dates'
function Page() {
  const { pathname, search } = useLocation()
  const covered = useOverlayActive()
  const navigate = useNavigate()
  return (
    <>
      <output data-testid="where">{pathname + search}</output>
      <output data-testid="covered">{String(covered)}</output>
      <button type="button" data-tour="nav-accounts" />
      <button type="button" aria-label={DATES} onClick={() => navigate('/transactions?from=2026-12-01')} />
    </>
  )
}
const renderTour = (route = '/') => renderWithProviders(<><Page /><GuidedTour /></>, { route })
const where = () => screen.getByTestId('where').textContent
const next = (name = 'Next') => fireEvent.click(screen.getByRole('button', { name }))

beforeEach(() => {
  vi.clearAllMocks()
  canWrite = true
  preferences = PREFERENCES
  vi.mocked(authApi.updatePreferences).mockResolvedValue({ ...PREFERENCES, tutorial_seen: true })
  // The DOM of the tests has no layout: give every element a size.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 100, 40))
})
afterEach(() => vi.restoreAllMocks())

describe('GuidedTour', () => {
  it('opens on the first visit, walks the pages and remembers being skipped', async () => {
    renderTour()
    expect(screen.getByRole('dialog', { name: 'Welcome to Owlgarth Finances' })).toBeTruthy()
    // The phone's bottom bar stays: the tour points at it.
    expect(screen.getByTestId('covered').textContent).toBe('false')

    next('Start the tour')
    next()
    expect(where()).toBe('/accounts')
    expect(screen.getByText('2 of 10')).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('tour-frame').style.left).toBe('6px'))
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Next'))

    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(where()).toBe('/')
    expect(authApi.updatePreferences).toHaveBeenCalledExactlyOnceWith({ tutorial_seen: true })
  })

  it('stays closed once it was seen', () => {
    preferences = { ...PREFERENCES, tutorial_seen: true }
    renderTour()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('does not interrupt another page', () => {
    renderTour('/transactions')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the dates of a list between two steps on it', () => {
    renderTour('/?tour=1')
    next('Start the tour')
    next()
    next()
    expect(where()).toBe('/transactions')
    fireEvent.click(screen.getByRole('button', { name: DATES }))
    next()
    expect(where()).toBe('/transactions?from=2026-12-01')
  })

  it('opens again from its link and leaves a clean address', () => {
    preferences = { ...PREFERENCES, tutorial_seen: true }
    renderTour('/?tour=1')
    next('Not now')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(where()).toBe('/')
    expect(authApi.updatePreferences).not.toHaveBeenCalled()
  })

  it('leaves out recording for people who can only look', () => {
    canWrite = false
    renderTour()
    next('Start the tour')
    expect(screen.getByText('1 of 9')).toBeTruthy()
    next()
    next()
    expect(screen.getByRole('dialog', { name: 'Three kinds of records' })).toBeTruthy()
  })

  it('keeps Tab inside the card', async () => {
    renderTour()
    const card = screen.getByRole('dialog')
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Start the tour'))
    fireEvent.keyDown(card, { key: 'Tab' })
    expect(document.activeElement?.textContent).toBe('Not now')
    fireEvent.keyDown(card, { key: 'Tab', shiftKey: true })
    expect(document.activeElement?.textContent).toBe('Start the tour')
  })

  it('moves with the arrow keys and ends on Home', () => {
    renderTour()
    for (let i = 0; i < 10; i++) fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' })
    expect(screen.getByRole('dialog', { name: 'That is all' })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowLeft' })
    expect(screen.getByRole('dialog', { name: 'Go anywhere quickly' })).toBeTruthy()
    next()
    next('Done')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(where()).toBe('/')
  })
})
