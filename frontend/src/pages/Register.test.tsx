// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'

import { renderWithProviders } from '../test/testUtils'
import Register from './Register'

const { registerMock, authState } = vi.hoisted(() => ({
  registerMock: vi.fn(),
  authState: { isAuthenticated: false, isLoading: false },
}))

vi.mock('../contexts/AuthContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../contexts/AuthContext')>()
  return {
    ...actual,
    useAuth: () => ({
      register: registerMock,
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

// The legal versions gate the step's Next button and the public currency
// catalog feeds the (unmounted) second step: answer the legal fetches in
// place and keep the catalog pending, so no request leaves the test.
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>()
  const legalDoc = { version: '2026-01-01', effective_date: '2026-01-01', content: 'doc' }
  const pending = () => new Promise<never>(() => {})
  return {
    ...actual,
    legalApi: {
      ...actual.legalApi,
      getTerms: () => Promise.resolve(legalDoc),
      getPrivacy: () => Promise.resolve(legalDoc),
    },
    currenciesApi: { ...actual.currenciesApi, publicCatalog: pending },
  }
})

// The labels associate through htmlFor, so resolve them by the input's id.
const requiredMarker = (input: Element) =>
  document.querySelector(`label[for="${input.id}"]`)?.querySelector('span.text-negative')

beforeEach(() => {
  authState.isAuthenticated = false
  authState.isLoading = false
  vi.clearAllMocks()
})

describe('Register', () => {
  it('marks the email and password fields required with a visible marker', () => {
    renderWithProviders(<Register />)
    const email = screen.getByLabelText(/^Email address/)
    expect(email.hasAttribute('required')).toBe(true)
    expect(requiredMarker(email)?.textContent).toBe('*')
    const password = screen.getByLabelText(/^Password/)
    expect(password.hasAttribute('required')).toBe(true)
    expect(requiredMarker(password)?.textContent).toBe('*')
    // The shared PasswordField carries the reset floor with the marker.
    expect((password as HTMLInputElement).minLength).toBe(8)
  })
})
