// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '../../test/testUtils'
import { STICKY_FOOTER_PHONE_BOTTOM_CLASS } from './bottomNavClearance'
import FormPage from './FormPage'

const TITLE = 'Form page title'
const BODY_TEXT = 'form body'
const FOOTER_TEXT = 'save action'
const BACK_LABEL = 'Back'

describe('FormPage', () => {
  it('publishes its sticky footer height on the document root and unsets it on unmount', () => {
    const root = document.documentElement
    const { unmount } = renderWithProviders(
      <FormPage title={TITLE} onClose={() => {}} footer={<div>{FOOTER_TEXT}</div>}>
        <p>{BODY_TEXT}</p>
      </FormPage>,
    )
    // The toast layer composes this custom property into its phone offset,
    // so it must exist exactly while a footer renders. happy-dom lays out
    // nothing, so only its presence (and its cleanup) is the contract here.
    const published = root.style.getPropertyValue('--form-footer-height')
    expect(published).not.toBe('')
    expect(published.endsWith('px')).toBe(true)
    unmount()
    expect(root.style.getPropertyValue('--form-footer-height')).toBe('')
  })

  it('leaves the custom property unset for a footer-less form', () => {
    renderWithProviders(
      <FormPage title={TITLE} onClose={() => {}}>
        <p>{BODY_TEXT}</p>
      </FormPage>,
    )
    expect(document.documentElement.style.getPropertyValue('--form-footer-height')).toBe('')
  })

  it('pins the sticky footer with the shared phone clearance class', () => {
    renderWithProviders(
      <FormPage title={TITLE} onClose={() => {}} footer={<div>{FOOTER_TEXT}</div>}>
        <p>{BODY_TEXT}</p>
      </FormPage>,
    )
    const footer = screen.getByText(FOOTER_TEXT).parentElement!
    // The reservation literal lives in bottomNavClearance.ts and is spread
    // here - the footer must consume the shared constant, not a private copy.
    expect(footer.className).toContain(STICKY_FOOTER_PHONE_BOTTOM_CLASS)
    expect(footer.className).toContain('sticky bottom-0')
  })

  it('renders the labeled back affordance and the title heading', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithProviders(
      <FormPage title={TITLE} onClose={onClose}>
        <p>{BODY_TEXT}</p>
      </FormPage>,
    )
    expect(screen.getByRole('heading', { name: TITLE })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: BACK_LABEL }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
