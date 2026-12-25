// @vitest-environment happy-dom
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '../test/testUtils'
import { useOverlay, useOverlayActive } from './useOverlay'

const OPEN_A = 'open overlay one'
const OPEN_B = 'open overlay two'
const PANEL_TEXT = 'overlay panel'
const PROBE_ID = 'overlay-active'

function OverlayToggle({ name }: { name: string }) {
  const [open, setOpen] = useState(false)
  const panelRef = useOverlay(open, () => setOpen(false))
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        {name}
      </button>
      {open && (
        <div ref={panelRef} tabIndex={-1}>
          {PANEL_TEXT}
        </div>
      )}
    </>
  )
}

function OverlayActiveProbe() {
  const active = useOverlayActive()
  return <span data-testid={PROBE_ID}>{String(active)}</span>
}

describe('useOverlayActive', () => {
  it('re-renders when the first overlay opens and the last closes', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <>
        <OverlayActiveProbe />
        <OverlayToggle name={OPEN_A} />
      </>,
    )
    const probe = screen.getByTestId(PROBE_ID)
    expect(probe.textContent).toBe('false')
    await user.click(screen.getByRole('button', { name: OPEN_A }))
    expect(probe.textContent).toBe('true')
    await user.keyboard('{Escape}')
    expect(probe.textContent).toBe('false')
  })

  it('stays true while a second overlay is open, Escape closing only the topmost', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <>
        <OverlayActiveProbe />
        <OverlayToggle name={OPEN_A} />
        <OverlayToggle name={OPEN_B} />
      </>,
    )
    const probe = screen.getByTestId(PROBE_ID)
    await user.click(screen.getByRole('button', { name: OPEN_A }))
    expect(probe.textContent).toBe('true')
    await user.click(screen.getByRole('button', { name: OPEN_B }))
    expect(probe.textContent).toBe('true')
    // The stack-aware close takes one layer per press: the subscriber only
    // flips false when the LAST overlay leaves the stack.
    await user.keyboard('{Escape}')
    expect(probe.textContent).toBe('true')
    expect(screen.getAllByText(PANEL_TEXT)).toHaveLength(1)
    await user.keyboard('{Escape}')
    expect(probe.textContent).toBe('false')
  })

  it('refcounts the body scroll lock across stacked overlays', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <>
        <OverlayActiveProbe />
        <OverlayToggle name={OPEN_A} />
        <OverlayToggle name={OPEN_B} />
      </>,
    )
    expect(document.body.style.overflow).toBe('')
    await user.click(screen.getByRole('button', { name: OPEN_A }))
    expect(document.body.style.overflow).toBe('hidden')
    await user.click(screen.getByRole('button', { name: OPEN_B }))
    expect(document.body.style.overflow).toBe('hidden')
    await user.keyboard('{Escape}')
    expect(document.body.style.overflow).toBe('hidden')
    await user.keyboard('{Escape}')
    expect(document.body.style.overflow).toBe('')
  })
})
