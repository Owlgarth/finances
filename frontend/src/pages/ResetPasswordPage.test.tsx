// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'

import { renderWithProviders } from '../test/testUtils'
import ResetPasswordPage from './ResetPasswordPage'

const { authState } = vi.hoisted(() => ({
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

beforeEach(() => {
  authState.isAuthenticated = false
  authState.isLoading = false
  vi.clearAllMocks()
})

describe('ResetPasswordPage', () => {
  it('marks the new password field required with a visible marker', () => {
    // Both link params must be present or the page opens in its expired
    // state instead of the form.
    renderWithProviders(<ResetPasswordPage />, { route: '/reset-password?uid=u64&token=tok' })
    const password = screen.getByLabelText(/^New password/)
    expect(password.hasAttribute('required')).toBe(true)
    // The label associates through htmlFor, so resolve it by the input's id.
    expect(document.querySelector(`label[for="${password.id}"]`)?.querySelector('span.text-negative')?.textContent).toBe('*')
    expect((password as HTMLInputElement).minLength).toBe(8)
  })
})
