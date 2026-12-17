// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '../../test/testUtils'
import TagInput from './TagInput'

const { createMock, TAGS } = vi.hoisted(() => ({
  createMock: vi.fn(),
  TAGS: [
    { id: 1, name: 'Groceries', color: null },
    { id: 2, name: 'Fun', color: null },
  ],
}))

const ARIA_LABEL = 'Tags'
const NEW_NAME = 'newtag'
const EXISTING_NAME = 'Groceries'

vi.mock('../../hooks/useTags', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/useTags')>()
  return {
    ...actual,
    useTags: () => ({ data: TAGS }),
    useCreateTag: () => ({ mutateAsync: createMock, isPending: false }),
  }
})

vi.mock('../../hooks/usePermissions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/usePermissions')>()
  return { ...actual, usePermissions: () => ({ canWrite: true }) }
})

// The server's sentence rides an axios error's translated detail string.
function apiError(detail: string) {
  return Object.assign(new Error('Request failed'), {
    isAxiosError: true,
    response: { status: 400, data: { detail } },
  })
}

const SERVER_MESSAGE = 'A tag with this name already exists'

describe('TagInput', () => {
  it('opens the picker on focus with the workspace\u2019s tags as options', async () => {
    const user = userEvent.setup()
    renderWithProviders(<TagInput value={[]} onChange={() => {}} aria-label={ARIA_LABEL} />)
    const input = screen.getByRole('combobox', { name: ARIA_LABEL })
    expect(input.getAttribute('aria-expanded')).toBe('false')
    await user.click(input)
    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('listbox', { name: ARIA_LABEL })).toBeTruthy()
    expect(screen.getByRole('option', { name: EXISTING_NAME })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Fun' })).toBeTruthy()
  })

  it('closes the panel, shows the server\u2019s message and keeps the typed text when a create fails', async () => {
    const user = userEvent.setup()
    createMock.mockRejectedValue(apiError(SERVER_MESSAGE))
    renderWithProviders(<TagInput value={[]} onChange={() => {}} aria-label={ARIA_LABEL} />)
    const input = screen.getByRole('combobox', { name: ARIA_LABEL })
    await user.click(input)
    await user.type(input, NEW_NAME)
    expect(screen.getByText(`Press Enter to create "${NEW_NAME}"`)).toBeTruthy()
    await user.keyboard('{Enter}')
    expect(createMock).toHaveBeenCalledWith({ name: NEW_NAME })
    // The panel closes so the message under the input is visible, the
    // message is the server's own sentence, and the typed text stays for a
    // retry.
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(SERVER_MESSAGE)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect((input as HTMLInputElement).value).toBe(NEW_NAME)
  })

  it('clears the error message once the text changes again', async () => {
    const user = userEvent.setup()
    createMock.mockRejectedValue(apiError(SERVER_MESSAGE))
    renderWithProviders(<TagInput value={[]} onChange={() => {}} aria-label={ARIA_LABEL} />)
    const input = screen.getByRole('combobox', { name: ARIA_LABEL })
    await user.click(input)
    await user.type(input, NEW_NAME)
    await user.keyboard('{Enter}')
    expect(screen.getByRole('alert')).toBeTruthy()
    await user.type(input, 'x')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('picks an exact-name existing tag on Enter instead of creating', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    createMock.mockClear()
    renderWithProviders(<TagInput value={[]} onChange={onChange} aria-label={ARIA_LABEL} />)
    const input = screen.getByRole('combobox', { name: ARIA_LABEL })
    await user.click(input)
    await user.type(input, EXISTING_NAME)
    await user.keyboard('{Enter}')
    expect(onChange).toHaveBeenCalledWith([1])
    expect(createMock).not.toHaveBeenCalled()
  })

  it('consumes Escape so a surrounding dialog does not also close', async () => {
    const user = userEvent.setup()
    renderWithProviders(<TagInput value={[]} onChange={() => {}} aria-label={ARIA_LABEL} />)
    const input = screen.getByRole('combobox', { name: ARIA_LABEL })
    await user.click(input)
    expect(screen.getByRole('listbox')).toBeTruthy()
    // A document-level Escape listener (Modal's dismissal pattern) must not
    // see an unconsumed key while the panel is open: the picker swallows
    // the press, so the dialog holds its place and only the picker closes.
    let dialogSawUnconsumedEscape = false
    const documentListener = (e: Event) => {
      if (!e.defaultPrevented) dialogSawUnconsumedEscape = true
    }
    document.addEventListener('keydown', documentListener)
    try {
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(dialogSawUnconsumedEscape).toBe(false)
      expect(screen.queryByRole('listbox')).toBeNull()
    } finally {
      document.removeEventListener('keydown', documentListener)
    }
    // With the panel closed the next press passes through unconsumed: it
    // is the surrounding dialog's to act on.
    document.addEventListener('keydown', documentListener)
    try {
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(dialogSawUnconsumedEscape).toBe(true)
    } finally {
      document.removeEventListener('keydown', documentListener)
    }
  })
})
