// Pure helpers for personal bookmarks: turning a stored bookmark into the
// route it opens, deciding whether the current location IS that route, and
// converting the pages' URL search params to/from the stored params dict.

import type { Bookmark } from '../types'

// One encoding of the route shape feeds both directions: the path a bookmark
// navigates to and the location facts the active-state helper compares
// against can never disagree.
function bookmarkRoute(b: Bookmark): { pathname: string; params: Record<string, string> } {
  if (b.kind === 'budget') {
    return {
      pathname: `/budgets/${b.budget_id}`,
      params: b.currency_code === null ? {} : { currency: b.currency_code },
    }
  }
  return { pathname: `/${b.kind}`, params: b.params }
}

/** Route string for a NavLink `to`: a budget bookmark opens the budget page
    seeded with its currency; a filter bookmark replays its saved params
    (empty params = the plain, unfiltered page). */
export function bookmarkTargetPath(b: Bookmark): string {
  const { pathname, params } = bookmarkRoute(b)
  const search = new URLSearchParams(params).toString()
  return search === '' ? pathname : `${pathname}?${search}`
}

/** Key-set-and-value equality: the same keys with the same values, in any
    insertion order. */
function paramsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const aKeys = Object.keys(a)
  return aKeys.length === Object.keys(b).length && aKeys.every((key) => a[key] === b[key])
}

/**
 * Whether the current location is the bookmark's saved view: the pathname
 * must match exactly AND the current params, minus `page`, must equal the
 * saved params - the saved view is either the view you are on or it is not,
 * so one extra param (a filter the bookmark does not hold) already breaks
 * the match. A budget page's viewed period stays exempt: a bookmark never
 * captures a period (periods rot), so period flips keep a budget bookmark
 * active. NavLink's own isActive matches pathname only - it would light up
 * every /transactions bookmark together - so drive styling from THIS
 * helper inside the NavLink className callback.
 */
export function bookmarkIsActive(b: Bookmark, location: { pathname: string; search: string }): boolean {
  const target = bookmarkRoute(b)
  if (location.pathname !== target.pathname) return false
  const current = paramsFromSearchParams(new URLSearchParams(location.search))
  if (b.kind === 'budget') delete current.period
  return paramsEqual(current, target.params)
}

/**
 * The bookmark whose saved view the given params ARE, for the list pages:
 * same kind, equal saved params (pass the page's params already minus
 * `page`, as `paramsFromSearchParams` returns them), never an archived row.
 * The list is position-ordered (the list hook's contract), so find() IS
 * first-in-position-order when two bookmarks hold the same params.
 * Sidebar visibility is irrelevant here - a sidebar-hidden bookmark is
 * still the bookmark the current view would edit.
 */
export function findMatchingBookmark(
  bookmarks: Bookmark[],
  kind: 'transactions' | 'planned',
  params: Record<string, string>,
): Bookmark | null {
  return bookmarks.find((b) => b.kind === kind && !b.is_archived && paramsEqual(b.params, params)) ?? null
}

/** Capture side: the page's search params as a bookmark's params dict.
    `page` is dropped - pagination is where-you-are, not a saved filter. */
export function paramsFromSearchParams(sp: URLSearchParams): Record<string, string> {
  const params = Object.fromEntries(sp)
  delete params.page
  return params
}

/** How many saved params carry a value - the filter-count summaries show.
    An empty string filters nothing, so it does not count. */
export function countActiveFilters(params: Record<string, string>): number {
  return Object.values(params).filter((value) => value !== '').length
}
