import { useState } from 'react'
import { useLocation, useNavigationType, type Location } from 'react-router-dom'
import type { Bookmark } from '../types'
import { openedFromBookmarkId } from '../utils/bookmarks'

/**
 * The bookmark the current view was opened from, resolved against the
 * given list - or null when the page was not entered through a bookmark
 * link (or the latched bookmark has since left the list).
 *
 * Bookmark links carry their id in router state, but the latch here is
 * load-bearing: the page's own URL rewrites (filter chips, search, the
 * stepper) navigate with replace and do not forward router state, so a
 * live read of location.state would drop the id on the first filter
 * change - exactly when the update-in-place offer must survive. A fresh
 * history entry re-latches from its own state: a new bookmark push takes
 * the new id, a plain push (a nav tab, a section link) or a back/forward
 * to a state-less entry clears it. A replace rewrite is an edit of the
 * current view, not a new arrival - it keeps the latched id.
 *
 * Render-adjust form (prev-value latch, no effects): each write lands on
 * a location the guard disproves, so it terminates by construction and is
 * StrictMode-idempotent.
 */
export function useOpenedFromBookmark(bookmarks: Bookmark[]): Bookmark | null {
  const location = useLocation()
  const navigationType = useNavigationType()
  const [latch, setLatch] = useState<{ location: Location; id: number | null }>(() => ({
    location,
    id: openedFromBookmarkId(location.state),
  }))
  if (latch.location !== location) {
    setLatch({
      location,
      id: navigationType === 'REPLACE' ? latch.id : openedFromBookmarkId(location.state),
    })
  }
  const id = latch.id
  return id !== null ? (bookmarks.find((b) => b.id === id) ?? null) : null
}
