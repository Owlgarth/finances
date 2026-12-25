// @vitest-environment happy-dom
import { useNavigate } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithProviders } from '../test/testUtils'
import { DESKTOP_QUERY } from './useBreakpoint'
import { useRouteFocus } from './useRouteFocus'

// The viewport tier comes from matchMedia, which happy-dom cannot emulate
// per test: back the media queries with a set the tests mutate instead.
const { mediaMatches } = vi.hoisted(() => ({ mediaMatches: new Set<string>() }))
vi.mock('./useMediaQuery', () => ({ useMediaQuery: (query: string) => mediaMatches.has(query) }))

const NAVIGATE_LABEL = 'navigate'
const HEADING_TEXT = 'Page heading'
const FIELD_LABEL = 'field in main'

// The probe sits in the persistent nav chrome and navigates on click,
// mirroring how the hook runs beside MainLayout: probe and chrome outside
// <main>, the page's heading and fields inside it.
function RouteProbe({ to }: { to: string }) {
  useRouteFocus()
  const navigate = useNavigate()
  return (
    <button type="button" onClick={() => navigate(to)}>
      {NAVIGATE_LABEL}
    </button>
  )
}

function RouteHarness({ to, withHeading = true }: { to: string; withHeading?: boolean }) {
  return (
    <>
      <nav>
        <RouteProbe to={to} />
      </nav>
      <main>
        {withHeading && <h1 tabIndex={-1}>{HEADING_TEXT}</h1>}
        <input aria-label={FIELD_LABEL} />
      </main>
    </>
  )
}

const navigateButton = () => screen.getByRole('button', { name: NAVIGATE_LABEL })
const heading = () => screen.getByRole('heading', { name: HEADING_TEXT })

beforeEach(() => {
  mediaMatches.clear()
})

describe('useRouteFocus', () => {
  it('does not move focus on first load', () => {
    renderWithProviders(<RouteHarness to="/budgets" />)
    expect(document.activeElement).toBe(document.body)
  })

  it('focuses the page heading when the pathname changes', async () => {
    const user = userEvent.setup()
    renderWithProviders(<RouteHarness to="/budgets" />)
    await user.click(navigateButton())
    expect(document.activeElement).toBe(heading())
  })

  it('keeps its focus when only the query string changes', async () => {
    const user = userEvent.setup()
    const view = renderWithProviders(<RouteHarness to="/budgets" />)
    await user.click(navigateButton())
    expect(document.activeElement).toBe(heading())
    // Park focus on the nav chrome, then fire the search-only navigation
    // without moving focus: the skip must leave the parked focus in place.
    view.rerender(<RouteHarness to="/budgets?filter=recent" />)
    navigateButton().focus()
    fireEvent.click(navigateButton())
    expect(document.activeElement).toBe(navigateButton())
  })

  it('does not refocus when navigating to the same pathname', async () => {
    const user = userEvent.setup()
    const view = renderWithProviders(<RouteHarness to="/budgets" />)
    await user.click(navigateButton())
    expect(document.activeElement).toBe(heading())
    view.rerender(<RouteHarness to="/budgets" />)
    await user.click(navigateButton())
    // The click itself parks focus on the nav button; only the
    // same-pathname skip keeps it there instead of bouncing to the heading.
    expect(document.activeElement).toBe(navigateButton())
  })

  it('yields to focus already sitting inside main', () => {
    renderWithProviders(<RouteHarness to="/budgets" />)
    const field = screen.getByLabelText(FIELD_LABEL) as HTMLInputElement
    field.focus()
    // fireEvent, not user-event: a real click would move focus to the
    // button and erase the precondition this test is about.
    fireEvent.click(navigateButton())
    expect(document.activeElement).toBe(field)
  })

  it('takes focus parked on the main element itself', () => {
    renderWithProviders(<RouteHarness to="/budgets" />)
    ;(screen.getByRole('main') as HTMLElement).focus()
    fireEvent.click(navigateButton())
    expect(document.activeElement).toBe(heading())
  })

  it('falls back to the main element when the page has no heading', async () => {
    const user = userEvent.setup()
    renderWithProviders(<RouteHarness to="/budgets" withHeading={false} />)
    await user.click(navigateButton())
    expect(document.activeElement).toBe(screen.getByRole('main'))
  })

  describe('with the desktop tier active', () => {
    beforeEach(() => {
      mediaMatches.add(DESKTOP_QUERY)
    })

    // One entry per record/create path that renders as a side panel over
    // the list at 1024+: those route swaps remount the list, whose own
    // mount effect restores row focus, so the heading must stay out of it.
    it.each([
      '/transactions/42',
      '/transfers/42',
      '/planned/new',
      '/planned/42',
      '/planned/rules/new',
      '/planned/rules/42',
      '/planned/42/pay',
      '/receipts/42',
      '/accounts/new',
      '/accounts/42/edit',
    ])('lets the list keep focus for the panel route %s', async (path) => {
      const user = userEvent.setup()
      renderWithProviders(<RouteHarness to={path} />)
      await user.click(navigateButton())
      expect(document.activeElement).toBe(navigateButton())
    })

    // Near-misses that must not read as panel routes: the list itself,
    // non-numeric ids, deeper segments, and paths that only prefix-match.
    it.each([
      '/transactions',
      '/transactions/abc',
      '/transactions/42/x',
      '/transfers',
      '/planned',
      '/planned/rules',
      '/planned/42/pay/x',
      '/receipts',
      '/accounts',
      '/accounts/42',
      '/accounts/new/x',
      '/budgets',
    ])('focuses the heading for the plain route %s', async (path) => {
      const user = userEvent.setup()
      renderWithProviders(<RouteHarness to={path} />)
      await user.click(navigateButton())
      expect(document.activeElement).toBe(heading())
    })

    it('skips a tier crossing that does not change the pathname', async () => {
      const user = userEvent.setup()
      const view = renderWithProviders(<RouteHarness to="/budgets" />)
      await user.click(navigateButton())
      expect(document.activeElement).toBe(heading())
      mediaMatches.add(DESKTOP_QUERY)
      view.rerender(<RouteHarness to="/budgets" />)
      expect(document.activeElement).toBe(heading())
    })
  })

  it.each(['/transactions/42', '/planned/new', '/accounts/42/edit'])(
    'still focuses the heading below the desktop tier for %s',
    async (path) => {
      const user = userEvent.setup()
      renderWithProviders(<RouteHarness to={path} />)
      await user.click(navigateButton())
      expect(document.activeElement).toBe(heading())
    },
  )
})
