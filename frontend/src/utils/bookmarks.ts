// Pure helpers for personal bookmarks: turning a stored bookmark into the
// route it opens, deciding whether the current location IS that route, and
// converting the pages' URL search params to/from the stored params dict.
// A `range` preset stored instead of concrete dates (dates that move with
// the calendar) resolves to the CURRENT from/to at call time, so a
// bookmark saved last month opens this month's dates.

import { resolveDefaultRange } from './pageDefaults'
import type { Bookmark } from '../types'

/** Calendar start day for callers that cannot read the preference - the
 *  UserPreferencesContext fallback (7 = Sunday). Week-preset bookmarks on
 *  a custom start day need the real value, so call sites with the
 *  preference in scope pass it explicitly. */
const FALLBACK_CALENDAR_START_DAY = 7

/**
 * A saved params dict with its `range` preset resolved to the current
 * from/to dates: week/month/year expand and replace any stored dates (a
 * preset IS the view; concrete dates beside one are stale), an unknown
 * range key drops (the pages never write one, so a stale key must not sit
 * in the replayed URL), everything else passes through verbatim.
 */
function expandedParams(params: Record<string, string>, calendarStartDay: number): Record<string, string> {
  const expanded = { ...params }
  const range = expanded['range']
  delete expanded['range']
  if (range === 'week' || range === 'month' || range === 'year') {
    const resolved = resolveDefaultRange(range, calendarStartDay)
    if (resolved) {
      delete expanded['from']
      delete expanded['to']
      expanded['from'] = resolved.from
      expanded['to'] = resolved.to
    }
  }
  return expanded
}

// One encoding of the route shape feeds both directions: the path a bookmark
// navigates to and the location facts the active-state helper compares
// against can never disagree.
function bookmarkRoute(
  b: Bookmark,
  calendarStartDay: number = FALLBACK_CALENDAR_START_DAY,
): { pathname: string; params: Record<string, string> } {
  if (b.kind === 'budget') {
    return {
      pathname: `/budgets/${b.budget_id}`,
      params: b.currency_code === null ? {} : { currency: b.currency_code },
    }
  }
  if (b.kind === 'account') {
    return { pathname: `/accounts/${b.account_id}`, params: {} }
  }
  return { pathname: `/${b.kind}`, params: expandedParams(b.params, calendarStartDay) }
}

/** Route string for a NavLink `to`: a budget bookmark opens the budget page
    seeded with its currency, an account bookmark opens the account page,
    and a filter bookmark replays its saved params with a `range` preset
    resolved to the current dates (empty params = the plain, unfiltered
    page). */
export function bookmarkTargetPath(b: Bookmark, calendarStartDay: number = FALLBACK_CALENDAR_START_DAY): string {
  const { pathname, params } = bookmarkRoute(b, calendarStartDay)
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
 * saved params (with a `range` preset resolved to the current dates - the
 * pages always carry concrete dates in the URL, so both sides compare in
 * dates). The saved view is either the view you are on or it is not, so
 * one extra param (a filter the bookmark does not hold) already breaks
 * the match. A budget page's viewed period stays exempt: a bookmark never
 * captures a period (periods rot), so period flips keep a budget bookmark
 * active. NavLink's own isActive matches pathname only - it would light up
 * every /transactions bookmark together - so drive styling from THIS
 * helper inside the NavLink className callback.
 */
export function bookmarkIsActive(
  b: Bookmark,
  location: { pathname: string; search: string },
  calendarStartDay: number = FALLBACK_CALENDAR_START_DAY,
): boolean {
  const target = bookmarkRoute(b, calendarStartDay)
  if (location.pathname !== target.pathname) return false
  const current = paramsFromSearchParams(new URLSearchParams(location.search))
  if (b.kind === 'budget') delete current.period
  return paramsEqual(current, target.params)
}

/**
 * The bookmark whose saved view the given params ARE, for the list pages:
 * same kind, and the saved params (with a `range` preset resolved to the
 * current dates) equal the given params (pass the page's params already
 * minus `page`, as `paramsFromSearchParams` returns them). Pinned is
 * irrelevant here - an unpinned bookmark is still the bookmark the
 * current view would edit; there is no other visibility state. The list
 * is position-ordered (the list hook's contract), so find() IS
 * first-in-position-order when two bookmarks hold the same params. The
 * kind stays the three list pages' kinds; an account page matches by its
 * own id instead (it has no params to compare).
 */
export function findMatchingBookmark(
  bookmarks: Bookmark[],
  kind: 'transactions' | 'planned' | 'transfers',
  params: Record<string, string>,
  calendarStartDay: number = FALLBACK_CALENDAR_START_DAY,
): Bookmark | null {
  return (
    bookmarks.find((b) => b.kind === kind && paramsEqual(expandedParams(b.params, calendarStartDay), params)) ?? null
  )
}

/** Capture side: the page's search params as a bookmark's params dict.
    `page` is dropped - pagination is where-you-are, not a saved filter. */
export function paramsFromSearchParams(sp: URLSearchParams): Record<string, string> {
  const params = Object.fromEntries(sp)
  delete params.page
  return params
}

// Opened-from tracking: every bookmark link carries the bookmark's id in
// router state, so the destination page's Save view menu can offer
// update-in-place once the view's filters drift from the saved ones. The
// key lives in ONE place, paired with the reader below.

/** Router-state key a bookmark link carries its id under. */
const BOOKMARK_ID_STATE_KEY = 'bookmarkId'

/** Router state for a bookmark link; the destination page reads it back
    with openedFromBookmarkId. */
export function bookmarkLinkState(b: Bookmark): { bookmarkId: number } {
  return { [BOOKMARK_ID_STATE_KEY]: b.id }
}

/** The bookmark id a view was opened with (see bookmarkLinkState), or null
    when the location carries no such state - router state is untyped
    across navigations, so the shape is verified rather than trusted. */
export function openedFromBookmarkId(state: unknown): number | null {
  if (state === null || typeof state !== 'object') return null
  const id = (state as Record<string, unknown>)[BOOKMARK_ID_STATE_KEY]
  return typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null
}
