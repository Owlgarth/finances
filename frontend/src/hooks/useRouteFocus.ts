import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { useBreakpoint } from './useBreakpoint'

// Record/create paths that at 1024+ render in a side panel over the
// still-mounted list instead of as their own page. Mirrors the tier-wrapped
// route elements in App.tsx (TransactionRecordRoute and friends) - keep the
// two in sync. Ids are numeric database keys, matching the /^\d+$/ guards the
// panel hosts read their params with; a garbage id renders a bare list,
// which is a plain page again.
const DESKTOP_PANEL_ROUTES: RegExp[] = [
  /^\/transactions\/\d+$/,
  /^\/transfers\/\d+$/,
  /^\/planned\/(new|\d+)$/,
  /^\/planned\/rules\/(new|\d+)$/,
  /^\/planned\/\d+\/pay$/,
  /^\/receipts\/\d+$/,
  /^\/accounts\/new$/,
  /^\/accounts\/\d+\/edit$/,
]

/**
 * Route-change focus: a route swap remounts the page tree and drops focus
 * to <body>, so screen readers announced nothing about the page the user
 * just arrived at. On every pathname change, focus the page's h1 (the
 * PageHeader/FormPage headings, tabIndex={-1}) so assistive tech announces
 * the new page title, falling back to <main> for pages without a heading.
 * Search-only changes (filters, tabs, panel opens that rewrite the query
 * string) change no pathname and never fire this.
 *
 * The first load is skipped - nothing meaningful holds focus yet, and
 * announcing an unrequested page is wrong. A viewport-tier crossing re-runs
 * the effect without a navigation and is skipped the same way (the seed
 * pathname still matches).
 *
 * Three situations keep their own focus instead:
 * - A panel route at 1024+ (DESKTOP_PANEL_ROUTES): the route swap remounts
 *   the list page, whose own mount effect restores focus to the selected
 *   row. Below 1024 the same paths are full record pages and DO get the
 *   heading focus. Closing a panel is a plain list navigation again, so the
 *   heading takes over as the landing point.
 * - A page that places focus itself while mounting (a create form's
 *   autofocus first field): yield when focus already sits inside <main> at
 *   effect time. Focus on the nav chrome (which survives the route swap) or
 *   on <body> - the old page's focused element unmounted - is ours to move.
 *   Focus on <main> itself is a leftover click/fallback target, not a focus
 *   the page chose, so it does not count as claimed.
 *
 * preventScroll keeps the focus call from fighting scroll restoration: a
 * POP back to a long list must land at the restored offset, not scroll up
 * to the heading. Reached by document query - MainLayout exports no handle
 * and renders exactly one <main> element (the useMainScrollRestoration
 * precedent).
 */
export function useRouteFocus() {
  const { pathname } = useLocation()
  const { isDesktop } = useBreakpoint()
  const lastSeenPathname = useRef(pathname)

  useEffect(() => {
    if (lastSeenPathname.current === pathname) return
    lastSeenPathname.current = pathname
    if (isDesktop && DESKTOP_PANEL_ROUTES.some((route) => route.test(pathname))) return
    const main = document.querySelector('main')
    const active = document.activeElement
    if (main && active !== main && main.contains(active)) return
    const heading = document.querySelector<HTMLElement>('main h1')
    ;(heading ?? main)?.focus({ preventScroll: true })
  }, [pathname, isDesktop])
}
