import { MutationCache, QueryClient } from '@tanstack/react-query'

// App-wide QueryClient. Kept in its own module (not main.tsx) so main.tsx and
// contexts (AuthContext) can both import it without a circular
// main.tsx → App → AuthContext → main.tsx dependency.
export const queryClient = new QueryClient({
  // Paying, moving or deleting a planned payment changes which notifications
  // still apply, so every save refreshes the number on the bell.
  mutationCache: new MutationCache({
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['notifications', 'unread'] })
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000, // 5 min
      retry: 1,
    },
  },
})

/** Runs one batch of delete cache cleanup AFTER the deleting host has
 *  unmounted: call it from a delete mutation's onSuccess, after the
 *  close/navigate callbacks have run. removeQueries is useless while a
 *  live observer holds the dying key: useQuery's render path re-creates
 *  a removed entry (QueryObserver.getOptimisticResult -> queryCache.build),
 *  and the observer's setOptions then fetches the fresh, dataless query -
 *  the deleted id refetches and 404s. And one tick later is not enough
 *  either: the route change the same onSuccess triggers is a transition
 *  render, so the old page (with its observer) stays mounted for several
 *  frames after the URL changed, well past any macrotask timer. The
 *  family invalidation is kept off the dying keys for that window by
 *  invalidateFamilyAfterDelete; this helper finishes the job - it waits
 *  (bounded retries) until no observer subscribes to any of the dying
 *  keys, i.e. the hosts have really unmounted, and only then removes
 *  them. If the retries run out the removal happens anyway: cache hygiene
 *  wins over a mount that outlived the record by a second. The receipt
 *  deferred-delete (hooks/useDeferredDelete.tsx) holds the same invariant
 *  at commit time; this is that invariant squeezed to the unmount edge
 *  for an immediate delete. */
const CLEANUP_RETRY_MS = 25
const CLEANUP_RETRY_MAX = 40

export function deferDeleteCleanup(dyingKeys: Array<readonly unknown[]>): void {
  const removeWhenUnobserved = (retriesLeft: number): void => {
    const cache = queryClient.getQueryCache()
    const stillObserved = dyingKeys.some((key) => {
      const entry = cache.find({ queryKey: key })
      return entry !== undefined && entry.getObserversCount() > 0
    })
    if (stillObserved && retriesLeft > 0) {
      setTimeout(() => removeWhenUnobserved(retriesLeft - 1), CLEANUP_RETRY_MS)
      return
    }
    dyingKeys.forEach((key) => queryClient.removeQueries({ queryKey: key }))
  }
  setTimeout(() => removeWhenUnobserved(CLEANUP_RETRY_MAX), 0)
}

/** Invalidates one query family after a delete, EXCEPT the deleted
 *  record's own keys. The close-and-navigate a delete onSuccess triggers
 *  is a transition render: the old page (with any observer it holds on
 *  the deleted id's detail or usage query) can stay mounted for several
 *  frames after the URL has already changed, so a plain family
 *  invalidation matches those keys and refetches them into a 404. The
 *  predicate excludes them here - deterministically, whatever is still
 *  mounted - and the deferred removeQueries in deferDeleteCleanup drops
 *  them once the hosts unmounted. */
export function invalidateFamilyAfterDelete(
  familyKey: readonly unknown[],
  dyingKeys: Array<readonly unknown[]>,
): void {
  queryClient.invalidateQueries({
    queryKey: familyKey,
    predicate: (query) =>
      !dyingKeys.some(
        (dying) =>
          dying.length === query.queryKey.length &&
          dying.every((member, index) => member === query.queryKey[index]),
      ),
  })
}
