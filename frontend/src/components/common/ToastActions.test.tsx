// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '../../test/testUtils'
import ToastActions from './ToastActions'

const FIRST_LABEL = 'Undo'
const SHARED_LABEL = 'View'

describe('ToastActions', () => {
  it('renders one button per action, in display order, all type="button"', () => {
    renderWithProviders(
      <ToastActions
        actions={[
          { label: FIRST_LABEL, onClick: () => {} },
          { label: SHARED_LABEL, onClick: () => {} },
        ]}
      />,
    )
    const buttons = screen.getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual([FIRST_LABEL, SHARED_LABEL])
    for (const button of buttons) expect(button.getAttribute('type')).toBe('button')
  })

  it('routes each click to its own action, even when labels repeat', async () => {
    // Two actions of one toast can share a label (keyed by position, not
    // label), so a click on the first must never fire the second.
    const user = userEvent.setup()
    const first = vi.fn()
    const second = vi.fn()
    renderWithProviders(
      <ToastActions
        actions={[
          { label: SHARED_LABEL, onClick: first },
          { label: SHARED_LABEL, onClick: second },
        ]}
      />,
    )
    const [firstButton, secondButton] = screen.getAllByRole('button', { name: SHARED_LABEL })
    await user.click(firstButton)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    await user.click(secondButton)
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).toHaveBeenCalledTimes(1)
  })
})
