import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { favoritesApi } from '../api/client'
import type { FavoriteInput } from '../api/client'

// Cache key for the favorites list. The API is workspace-scoped (rows are
// personal per workspace), so this is a workspace-scoped key: WorkspaceContext's
// switch purge removes it with the other workspace keys. It must NOT join
// userScopedQueryKeys in WorkspaceContext.tsx.

/** Query key for the user's favorite list in the current workspace. */
export const favoritesKey = ['favorites'] as const

/**
 * The user's favorites in the current workspace, ordered by position (the
 * manage page's order and the chips' order).
 *
 * Pass enabled: false at call sites that mount without a workspace
 * (BottomNav renders workspace-less) - the useBookmarks precedent: an
 * ambient workspace-scoped GET with no workspace is only ever rejected.
 * The ambient hook call stays unconditional at every workspace-gated site.
 */
export function useFavorites(enabled = true) {
  return useQuery({
    queryKey: favoritesKey,
    queryFn: () => favoritesApi.list(),
    refetchOnWindowFocus: 'always',
    enabled,
  })
}

// Mutations own their invalidation; success/error copy lives with the
// consuming components so each surface speaks its own i18n namespace.

/** Create a favorite; refetches the list on success. */
export function useCreateFavorite() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (data: FavoriteInput) => favoritesApi.create(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: favoritesKey })
    },
  })
}

/** Full-replace edit of a favorite; refetches the list on success. */
export function useUpdateFavorite() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: FavoriteInput }) => favoritesApi.update(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: favoritesKey })
    },
  })
}

/** Swap a favorite with its neighbor (manage-page reorder); refetches. */
export function useMoveFavorite() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, direction }: { id: number; direction: 'up' | 'down' }) =>
      favoritesApi.move(id, direction),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: favoritesKey })
    },
  })
}
