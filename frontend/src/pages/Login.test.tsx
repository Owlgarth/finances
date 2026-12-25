// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '../test/testUtils'
import Login from './Login'

const { loginMock, verify2FAMock, authState } = vi.hoisted(() => ({
  loginMock: vi.fn(),
  verify2FAMock: vi.fn(),
  authState: { isAuthenticated: false, isLoading: false },
}))

vi.mock('../contexts/AuthContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contexts/AuthContext')>()
  return {
    ...actual,
    useAuth: () => ({
      login: loginMock,
      verify2FA: verify2FAMock,
      isAuthenticated: authState.isAuthenticated,
      isLoading: authState.isLoading,
    }),
  }
})

vi.mock('../contexts/UserPreferencesContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contexts/UserPreferencesContext')>()
  return {
    ...actual,
    useUserPreferences: () => ({ preferences: undefined, isLoading: false }),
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

const EMAIL_LABEL = /^Email address/
const PASSWORD_LABEL = /^Password/
const CODE_LABEL = /^Verification code/
const SIGN_IN_LABEL = 'Sign in'

// The labels associate through htmlFor, so resolve them by the input's id.
const requiredMarker = (input: Element) =>
  document.querySelector(`label[for="${input.id}"]`)?.querySelector('span.text-negative')

beforeEach(() => {
  authState.isAuthenticated = false
  authState.isLoading = false
  vi.clearAllMocks()
})

describe('Login', () => {
  it('marks the email and password fields required with a visible marker', () => {
    renderWithProviders(<Login />)
    const email = screen.getByLabelText(EMAIL_LABEL)
    expect(email.hasAttribute('required')).toBe(true)
    expect(requiredMarker(email)?.textContent).toBe('*')
    const password = screen.getByLabelText(PASSWORD_LABEL)
    expect(password.hasAttribute('required')).toBe(true)
    expect(requiredMarker(password)?.textContent).toBe('*')
  })

  it('marks the two-factor code required after a 2FA challenge', async () => {
    const user = userEvent.setup()
    loginMock.mockResolvedValue({ requires_2fa: true, temp_token: 'tmp-token' })
    renderWithProviders(<Login />)
    await user.type(screen.getByLabelText(EMAIL_LABEL), 'user@example.com')
    await user.type(screen.getByLabelText(PASSWORD_LABEL), 'sup3rsecret')
    await user.click(screen.getByRole('button', { name: SIGN_IN_LABEL }))
    const code = screen.getByLabelText(CODE_LABEL)
    expect(code.hasAttribute('required')).toBe(true)
    expect(requiredMarker(code)?.textContent).toBe('*')
  })
})
