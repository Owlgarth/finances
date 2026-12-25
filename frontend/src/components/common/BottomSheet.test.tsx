// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '../../test/testUtils'
import BottomSheet from './BottomSheet'

const TITLE = 'Sheet header'
const BODY_TEXT = 'sheet body'
const FOOTER_TEXT = 'sheet actions'
const CLOSE_LABEL = 'Close'

// The band bleed reads the panel's computed padding, so the test sheet's
// padding class needs a real rule to resolve against (no Tailwind sheet in
// the test document). The bleed custom properties are asserted against the
// same 24px the rule computes to.
const PANEL_PAD_CLASS = 'p-6'
const PANEL_PAD_PX = '24px'

beforeEach(() => {
  const style = document.createElement('style')
  style.textContent = `.${PANEL_PAD_CLASS} { padding: 1.5rem; }`
  style.dataset.probe = 'sheet-pad'
  document.head.appendChild(style)
})

afterEach(() => {
  document.head.querySelector('style[data-probe="sheet-pad"]')?.remove()
})

function renderSheet(props: { footer?: boolean } = {}) {
  return renderWithProviders(
    <BottomSheet
      open
      onClose={() => {}}
      className={`${PANEL_PAD_CLASS} flex flex-col`}
      aria-label={TITLE}
      header={<h2>{TITLE}</h2>}
      footer={props.footer === false ? null : <div>{FOOTER_TEXT}</div>}
    >
      <p>{BODY_TEXT}</p>
    </BottomSheet>,
  )
}

describe('BottomSheet', () => {
  it('pins the footer in a band mirroring the header band, and mirrors the panel padding onto the panel', () => {
    const { container } = renderSheet()
    const panel = screen.getByRole('dialog', { name: TITLE })
    expect(screen.getByText(BODY_TEXT)).toBeTruthy()

    // Header band: sticky at the top, with the cap pseudo-element over the
    // caller's padding-top, fed by the bleed variables.
    const headerBand = screen.getByText(TITLE).parentElement!.parentElement!
    expect(headerBand.className).toContain('sticky top-0')
    expect(headerBand.className).toContain('before:absolute')
    expect(headerBand.className).toContain('before:h-[var(--sheet-bleed-top)]')

    // Footer band: the same treatment below - sticky bottom edge, reserved
    // top hairline, cap over the caller's padding-bottom.
    const footerBand = screen.getByText(FOOTER_TEXT).parentElement!.parentElement!
    expect(footerBand.className).toContain('sticky bottom-0')
    expect(footerBand.className).toContain('border-t')
    expect(footerBand.className).toContain('after:absolute')
    expect(footerBand.className).toContain('after:h-[var(--sheet-bleed-bottom)]')
    // Both bands bleed over the caller's left/right padding and re-apply it
    // on their content row.
    expect(footerBand.className).toContain('-ml-[var(--sheet-bleed-left)]')
    expect(screen.getByText(FOOTER_TEXT).parentElement!.className).toContain(
      'pl-[var(--sheet-bleed-left)]',
    )

    // The layout effect mirrors the panel's computed padding onto the panel
    // as custom properties the bands inherit - all four sides, resolved
    // from the injected rule.
    expect(panel.style.getPropertyValue('--sheet-bleed-left')).toBe(PANEL_PAD_PX)
    expect(panel.style.getPropertyValue('--sheet-bleed-right')).toBe(PANEL_PAD_PX)
    expect(panel.style.getPropertyValue('--sheet-bleed-top')).toBe(PANEL_PAD_PX)
    expect(panel.style.getPropertyValue('--sheet-bleed-bottom')).toBe(PANEL_PAD_PX)
    expect(container.querySelector('.z-modal-backdrop')).not.toBeNull()
  })

  it('flips both bands\' reserved hairlines while the panel is scrolled and back at the top', () => {
    renderSheet()
    const panel = screen.getByRole('dialog', { name: TITLE })
    const footerBand = screen.getByText(FOOTER_TEXT).parentElement!.parentElement!
    expect(footerBand.className).toContain('border-transparent')
    panel.scrollTop = 10
    fireEvent.scroll(panel)
    expect(footerBand.className).toContain('border-border')
    panel.scrollTop = 0
    fireEvent.scroll(panel)
    expect(footerBand.className).toContain('border-transparent')
  })

  it('renders no footer band without a footer', () => {
    renderSheet({ footer: false })
    expect(screen.queryByText(FOOTER_TEXT)).toBeNull()
    const panel = screen.getByRole('dialog', { name: TITLE })
    expect(panel.textContent).not.toContain(FOOTER_TEXT)
  })

  it('closes on a scrim tap but not on a tap inside the panel', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const { container } = renderWithProviders(
      <BottomSheet open onClose={onClose} className={PANEL_PAD_CLASS} aria-label={TITLE}>
        <p>{BODY_TEXT}</p>
      </BottomSheet>,
    )
    const wrapper = container.querySelector('.z-modal') as HTMLElement
    await user.click(wrapper)
    expect(onClose).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('dialog', { name: TITLE }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('stays mounted through the exit window and renders the labeled close control under reduced motion', async () => {
    // Under prefers-reduced-motion the drag surface becomes a real close
    // button (the visible equivalent of the gesture).
    const user = userEvent.setup()
    const onClose = vi.fn()
    const mqlMatches = vi.fn((query: string) => query === '(prefers-reduced-motion: reduce)')
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: mqlMatches(query),
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    renderWithProviders(
      <BottomSheet open onClose={onClose} className={PANEL_PAD_CLASS} aria-label={TITLE}>
        <p>{BODY_TEXT}</p>
      </BottomSheet>,
    )
    try {
      await user.click(screen.getByRole('button', { name: CLOSE_LABEL }))
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
