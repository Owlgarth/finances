import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { tagsApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import type { TagCreateInput } from '../api/client'
import type { Tag } from '../types'

// Cache key for the workspace's tag list. The API is workspace-scoped (tags
// are shared by every member of one workspace), so this is a workspace-scoped
// key: it carries the workspace id (wsKey), so a switch can never serve
// another workspace's list, and WorkspaceContext's switch purge drops the
// left workspace's entry. It must NOT join userScopedQueryKeys in
// WorkspaceContext.tsx.

/** Query key for one workspace's tag list (name-ordered). */
export const tagsKey = (workspaceId: number | undefined) => wsKey(workspaceId, ['tags'])

/**
 * Every tag in the current workspace, name-ordered. Tags are
 * workspace-shared: every member reads them, any writer role manages them.
 *
 * Pass enabled: false at call sites that mount without a workspace - the
 * useBookmarks precedent: an ambient workspace-scoped GET with no workspace
 * is only ever rejected. The ambient hook call stays unconditional at every
 * workspace-gated site.
 */
export function useTags(enabled = true) {
  const { workspace } = useWorkspace()
  return useQuery({
    queryKey: tagsKey(workspace?.id),
    queryFn: () => tagsApi.list(),
    refetchOnWindowFocus: 'always',
    enabled,
  })
}

/** Every cached list or record that prints a tag: a rename or a delete shows
 *  there too. */
function useRefreshTagged() {
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  return () => {
    queryClient.invalidateQueries({ queryKey: tagsKey(workspace?.id) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['transactions']) })
  }
}

// Mutations own their invalidation; success/error copy lives with the
// consuming components so each surface speaks its own i18n namespace.

/** Create a tag; refetches the list on success. Rejects on the server's
 *  duplicate-name 400 so the caller can show the message inline. */
export function useCreateTag() {
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  return useMutation({
    mutationFn: (data: TagCreateInput) => tagsApi.create(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: tagsKey(workspace?.id) })
    },
  })
}

/** Rename a tag everywhere it is used; its color is kept. Rejects on the
 *  duplicate-name 400. */
export function useRenameTag() {
  const refresh = useRefreshTagged()
  return useMutation({
    mutationFn: ({ tag, name }: { tag: Tag; name: string }) => tagsApi.update(tag.id, { name, color: tag.color }),
    onSuccess: refresh,
  })
}

/** Delete a tag; the server takes it off every transaction. */
export function useDeleteTag() {
  const refresh = useRefreshTagged()
  return useMutation({ mutationFn: (tag: Tag) => tagsApi.delete(tag.id), onSuccess: refresh })
}
