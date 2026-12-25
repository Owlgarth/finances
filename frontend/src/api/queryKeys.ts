/**
 * Cache-key helpers for workspace-scoped queries.
 *
 * Every workspace-scoped cache key starts with the workspace id. The API
 * serves the *current* workspace on every endpoint, so an entry cached under
 * another workspace's id can never match a query read in this one: a
 * workspace switch (or create/delete/leave) can never show the previous
 * workspace's rows, totals or names while the new workspace's data is in
 * flight.
 *
 * Every cache access on a workspace-scoped family - the query's own key and
 * each invalidateQueries / getQueryData / setQueryData / removeQueries /
 * cancelQueries call - must go through the same `wsKey(workspaceId, [...])`
 * shape. TanStack matches by key prefix, so an access that forgets the id
 * silently matches nothing: a forgotten invalidation stops refreshing the
 * list it used to refresh.
 *
 * Keys that are NOT workspace-scoped stay unprefixed, with the family name at
 * position 0: 'user-preferences', '2fa-status', 'extraction-config' and
 * 'notifications' (kept across a switch by WorkspaceContext's keep set), plus 'workspaces',
 * 'workspace-current', 'currency-catalog', 'public-currencies' and
 * 'account-delete-check' (dropped and refetched on a switch like every other
 * unprefixed family). The keep-set predicate reads queryKey[0], so those
 * families must stay at position 0.
 */

/** First key member while no workspace is current (signed out, or the brief
 *  window during a switch while `workspace-current` refetches): a marker no
 *  workspace id or family name can collide with. Queries rarely fetch in this
 *  state - workspace-scoped queries mostly gate on workspace-derived ids -
 *  and whatever lands there is thrown away by the next switch purge. */
const NO_WORKSPACE = '__no-workspace__'

/** A workspace-scoped cache key: the workspace id first, then the family. */
export function wsKey(workspaceId: number | undefined, family: readonly unknown[]): readonly unknown[] {
  return [workspaceId ?? NO_WORKSPACE, ...family]
}

/**
 * placeholderData for a workspace-scoped query: keep the previous result only
 * when it came from the same workspace's key. The built-in `(prev) => prev`
 * (and keepPreviousData) would serve the previous workspace's data for the
 * moment a switch moves the key from one workspace id to the other - exactly
 * the cross-workspace flash the prefix discipline exists to prevent. Within
 * one workspace the behavior is identical: period changes, filter paging and
 * param edits keep their previous data while the new entry loads.
 */
export function wsPlaceholder(workspaceId: number | undefined) {
  return <T>(prev: T | undefined, prevQuery?: { queryKey: readonly unknown[] }): T | undefined =>
    prevQuery != null && prevQuery.queryKey[0] === (workspaceId ?? NO_WORKSPACE) ? prev : undefined
}
