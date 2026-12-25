// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '../../test/testUtils'
import Modal from './Modal'

const TITLE = 'Test dialog'
const BODY_TEXT = 'panel body'
const FOOTER_TEXT = 'footer actions'
const CLOSE_LABEL = 'Close'

describe('Modal', () => {
  it('renders the panel as a labeled dialog with the footer pinned below the scrolling body', () => {
    const { container } = renderWithProviders(
      <Modal open onClose={() => {}} title={TITLE} footer={<div>{FOOTER_TEXT}</div>}>
        <p>{BODY_TEXT}</p>
      </Modal>,
    )
    const dialog = screen.getByRole('dialog', { name: TITLE })
    expect(screen.getByText(BODY_TEXT)).toBeTruthy()
    const footer = screen.getByText(FOOTER_TEXT)
    // The footer slot renders after the body's scroll wrapper, so the
    // pinned actions sit below whatever scrolls.
    const bodyScroller = screen.getByText(BODY_TEXT).parentElement
    expect(bodyScroller?.className).toContain('overflow-y-auto')
    expect(dialog.lastElementChild?.contains(footer)).toBe(true)
    // The panel caps itself at 90vh and owns the scroll (host className
    // must never carry a height cap of its own).
    expect(dialog.className).toContain('max-h-[90vh]')
    expect(dialog.className).toContain('flex flex-col')
    // The visual scrim renders behind the panel wrapper.
    expect(container.querySelector('.z-modal-backdrop')).not.toBeNull()
  })

  it('sizes the panel through the size prop', () => {
    renderWithProviders(
      <Modal open onClose={() => {}} title={TITLE} size="sm">
        <p>{BODY_TEXT}</p>
      </Modal>,
    )
    expect(screen.getByRole('dialog', { name: TITLE }).className).toContain('max-w-sm')
  })

  it('closes from the labeled Close button, a scrim click, and a panel click stays open', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const { container } = renderWithProviders(
      <Modal open onClose={onClose} title={TITLE}>
        <p>{BODY_TEXT}</p>
      </Modal>,
    )
    await user.click(screen.getByRole('button', { name: CLOSE_LABEL }))
    expect(onClose).toHaveBeenCalledTimes(1)
    // Clicking the dimmed area (the centering wrapper, not the visual
    // scrim) dismisses; a click inside the panel stops at the panel.
    const wrapper = container.querySelector('.z-modal') as HTMLElement
    const panel = screen.getByRole('dialog', { name: TITLE })
    await user.click(wrapper)
    expect(onClose).toHaveBeenCalledTimes(2)
    await user.click(panel)
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('renders nothing while closed', () => {
    const { container } = renderWithProviders(
      <Modal open={false} onClose={() => {}} title={TITLE}>
        <p>{BODY_TEXT}</p>
      </Modal>,
    )
    expect(container.querySelector('.z-modal')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
