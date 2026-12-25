// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { createTestQueryClient, renderWithProviders } from '../test/testUtils'
import AcceptInvitationPage from './AcceptInvitationPage'

const { acceptInvitationMock, getPrivacyMock, getTermsMock, authState } = vi.hoisted(() => ({
  acceptInvitationMock: vi.fn(),
  getPrivacyMock: vi.fn(),
  getTermsMock: vi.fn(),
  authState: { isAuthenticated: false, isLoading: false },
}))

vi.mock('../contexts/AuthContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contexts/AuthContext')>()
  return {
    ...actual,
    useAuth: () => ({
      isAuthenticated: authState.isAuthenticated,
      isLoading: authState.isLoading,
    }),
  }
})

vi.mock('../i18n/LanguageContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../i18n/LanguageContext')>()
  return {
    ...actual,
    useLanguage: () => ({
      language: 'en',
      numberFormat: 'en',
      setLanguage: vi.fn(),
      setNumberFormat: vi.fn(),
    }),
  }
})

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>()
  return {
    ...actual,
    authApi: { ...actual.authApi, acceptInvitation: acceptInvitationMock },
    legalApi: { ...actual.legalApi, getTerms: getTermsMock, getPrivacy: getPrivacyMock },
  }
})

const JOIN_LABEL = 'Join workspace'
const SUCCESS_TITLE = 'Invitation accepted'
const LEGAL_DOC = { version: '2026-01-01', effective_date: '2026-01-01', content: 'doc' }

beforeEach(() => {
  authState.isAuthenticated = false
  authState.isLoading = false
  vi.clearAllMocks()
})

describe('AcceptInvitationPage', () => {
  it('invalidates the workspaces cache after a signed-in accept', async () => {
    const user = userEvent.setup()
    authState.isAuthenticated = true
    acceptInvitationMock.mockResolvedValue(undefined)
    const queryClient = createTestQueryClient()
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')
    renderWithProviders(<AcceptInvitationPage />, { route: '/invite?token=tok-123', queryClient })
    await user.click(screen.getByRole('button', { name: JOIN_LABEL }))
    expect(await screen.findByText(SUCCESS_TITLE)).toBeTruthy()
    expect(acceptInvitationMock).toHaveBeenCalledWith({ token: 'tok-123' })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['workspaces'] })
  })

  it('accepts anonymously with the consent versions and leaves the cache alone', async () => {
    const user = userEvent.setup()
    getTermsMock.mockResolvedValue(LEGAL_DOC)
    getPrivacyMock.mockResolvedValue(LEGAL_DOC)
    acceptInvitationMock.mockResolvedValue(undefined)
    const queryClient = createTestQueryClient()
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')
    renderWithProviders(<AcceptInvitationPage />, { route: '/invite?token=tok-123', queryClient })
    const submit = screen.getByRole('button', { name: JOIN_LABEL })
    // The submit stays disabled until the legal versions have loaded AND
    // the consent checkbox is ticked: fill the form first.
    await user.type(screen.getByLabelText(/^Password/), 'long-enough-pass')
    await user.click(screen.getByRole('checkbox'))
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false))
    await user.click(submit)
    expect(await screen.findByText(SUCCESS_TITLE)).toBeTruthy()
    expect(acceptInvitationMock).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'tok-123', password: 'long-enough-pass' }),
    )
    // No workspace list exists yet on the anonymous path, so nothing to
    // mark stale: the invalidation is signed-in-only by design.
    expect(invalidateSpy).not.toHaveBeenCalled()
  })
})
