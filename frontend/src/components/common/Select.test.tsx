// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'

import { DESKTOP_QUERY } from '../../hooks/useBreakpoint'
import { renderWithProviders } from '../../test/testUtils'
import Select from './Select'

// The viewport tier comes from matchMedia, which happy-dom cannot emulate
// per test: back the media queries with a set the tests mutate instead.
const { mediaMatches } = vi.hoisted(() => ({ mediaMatches: new Set<string>() }))

vi.mock('../../hooks/useMediaQuery', () => ({
  useMediaQuery: (query: string) => mediaMatches.has(query),
}))

// Desktop viewport: the anchored dropdown variant is the rendered shape.
beforeEach(() => {
  mediaMatches.clear()
  mediaMatches.add(DESKTOP_QUERY)
})

const OPTIONS = [
  { value: 'newest', label: 'Newest' },
  { value: 'oldest', label: 'Oldest' },
  { value: 'amount_desc', label: 'Amount high to low' },
]

const SORT_LABEL = 'Sort'
const ERROR_TEXT = 'Something is wrong'

describe('Select', () => {
  it('ends at the trigger when no error is set - no element follows the control', () => {
    const { container } = renderWithProviders(
      <Select value="newest" onChange={() => {}} options={OPTIONS} aria-label={SORT_LABEL} />,
    )
    expect(screen.queryByRole('alert')).toBeNull()
    // The root wrapper holds the trigger button and nothing else while the
    // panel is closed: a reserved empty error slot below the trigger would
    // show up as a second element child here.
    const wrapper = container.firstElementChild as HTMLElement
    expect(wrapper.className).toContain('relative')
    expect(wrapper.children.length).toBe(1)
    expect(wrapper.children[0].tagName).toBe('BUTTON')
  })

  it('renders the error row when an error is set - role="alert", icon, mt-1 spacing, 11px negative styling', () => {
    const { container } = renderWithProviders(
      <Select
        value="newest"
        onChange={() => {}}
        options={OPTIONS}
        aria-label={SORT_LABEL}
        error={ERROR_TEXT}
      />,
    )
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe(ERROR_TEXT)
    expect(alert.className).toContain('mt-1')
    expect(alert.className).toContain('text-[11px]')
    expect(alert.className).toContain('text-negative')
    expect(alert.querySelector('svg')).not.toBeNull()
    // The row is the element directly after the trigger inside the wrapper.
    const wrapper = container.firstElementChild as HTMLElement
    expect(wrapper.children.length).toBe(2)
    expect(wrapper.children[1]).toBe(alert)
    // The trigger carries the error treatment too.
    const trigger = screen.getByRole('button', { name: SORT_LABEL })
    expect(trigger.className).toContain('border-negative')
  })
})
