// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'

import { renderWithProviders } from '../../test/testUtils'
import PasswordField from './PasswordField'

const FIELD_LABEL = 'Password'

describe('PasswordField', () => {
  it('marks the field required and wires the hint when required is set', () => {
    renderWithProviders(
      <PasswordField
        id="password"
        label={FIELD_LABEL}
        value=""
        onChange={() => {}}
        autoComplete="current-password"
        required
        minLength={8}
        hint="At least 8 characters"
      />,
    )
    const input = screen.getByLabelText(/^Password/)
    expect(input.hasAttribute('required')).toBe(true)
    expect((input as HTMLInputElement).minLength).toBe(8)
    // The label associates through htmlFor, so resolve it by the input's id.
    expect(document.querySelector(`label[for="${input.id}"]`)?.querySelector('span.text-negative')?.textContent).toBe('*')
    expect(input.getAttribute('aria-describedby')).toBe('password-hint')
  })

  it('omits the marker, the required attribute and the hint wiring when optional', () => {
    renderWithProviders(
      <PasswordField
        id="password"
        label={FIELD_LABEL}
        value=""
        onChange={() => {}}
        autoComplete="current-password"
      />,
    )
    const input = screen.getByLabelText(/^Password/)
    expect(input.hasAttribute('required')).toBe(false)
    expect(document.querySelector(`label[for="${input.id}"]`)?.querySelector('span.text-negative')).toBeNull()
    expect(input.getAttribute('aria-describedby')).toBeNull()
  })
})
