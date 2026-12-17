import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { bookmarksApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import type { BookmarkCreateInput, BookmarkInput } from '../api/client'
import type { Bookmark } from '../types'
import { useWorkspace } from '../contexts/WorkspaceContext'

// Cache key for the bookmark list. The API is workspace-scoped (rows are
// personal per workspace), so this is a workspace-scoped key: it carries the
// workspace id (wsKey), so a switch can never serve another workspace's
// list, and WorkspaceContext's switch purge drops the left workspace's
// entry. It must NOT join userScopedQueryKeys in WorkspaceContext.tsx.

/** Query key for the user's bookmark list in one workspace. */
export const bookmarksKey = (workspaceId: number | undefined) => wsKey(workspaceId, ['bookmarks'])

/**
 * The user's bookmarks in the current workspace, ordered by position (the
 * manage page's order). Includes unpinned rows - consumers filter
 * client-side (sidebar/More show pinned rows only).
 *
 * Pass enabled: false at call sites that mount without a workspace
 * (Sidebar/BottomNav render workspace-less) - the useEnabledCurrencies
 * precedent: an ambient workspace-scoped GET with no workspace is only
 * ever rejected. The ambient hook call stays unconditional at every
 * workspace-gated site.
 */
export function useBookmarks(enabled = true) {
  const { workspace } = useWorkspace()
  return useQuery({
    queryKey: bookmarksKey(workspace?.id),
    queryFn: () => bookmarksApi.list(),
    refetchOnWindowFocus: 'always',
    enabled,
  })
}

/**
 * Sidebar and More-sheet section derivation, shared by both nav surfaces so
 * the visibility rule cannot drift between them: the section renders when
 * ANY bookmark exists, while entry rows list only PINNED bookmarks in list
 * order - uncapped (pinned is the one visibility setting; the old sidebar
 * cap preference is retired and nothing reads it). The list query is gated
 * on workspace presence (both nav surfaces render workspace-less; the
 * useEnabledCurrencies precedent).
 */
export function useVisibleBookmarks(): { any: boolean; visible: Bookmark[] } {
  const { workspace } = useWorkspace()
  const { data } = useBookmarks(workspace != null)
  const all = data ?? []
  const visible = all.filter((b) => b.is_pinned)
  return { any: all.length > 0, visible }
}

// Mutations own their invalidation; success/error copy lives with the
// consuming components so each surface speaks its own i18n namespace.

/** Create a bookmark; refetches the list on success. */
export function useCreateBookmark() {
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  return useMutation({
    mutationFn: (data: BookmarkCreateInput) => bookmarksApi.create(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: bookmarksKey(workspace?.id) })
    },
  })
}

/** Edit the editable fields (name/icon/color plus params/currency_code,
    full replace - see BookmarkInput); refetches. */
export function useUpdateBookmark() {
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: BookmarkInput }) => bookmarksApi.update(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: bookmarksKey(workspace?.id) })
    },
  })
}

/** Toggle pinned (the one visibility setting); refetches. */
export function useSetBookmarkVisibility() {
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  return useMutation({
    mutationFn: ({ id, ...data }: { id: number; is_pinned?: boolean }) =>
      bookmarksApi.setVisibility(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: bookmarksKey(workspace?.id) })
    },
  })
}

/** Swap a bookmark with its neighbor (manage-page reorder); refetches. */
export function useMoveBookmark() {
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  return useMutation({
    mutationFn: ({ id, direction }: { id: number; direction: 'up' | 'down' }) =>
      bookmarksApi.move(id, direction),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: bookmarksKey(workspace?.id) })
    },
  })
}

/** Delete a bookmark permanently; refetches the list on success. The
    variables carry the deleted row plus the pre-delete id order (captured
    from the rendered list before the request fires) so the consuming page
    can offer Undo with the row's exact place (useUndoBookmarkDelete). */
export function useDeleteBookmark() {
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  return useMutation({
    mutationFn: ({ bookmark }: { bookmark: Bookmark; orderIds: number[] }) =>
      bookmarksApi.delete(bookmark.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: bookmarksKey(workspace?.id) })
    },
  })
}

/** One Undo of a bookmark delete: recreate the row with its own fields,
    re-apply its pinned state (create always starts a row pinned - the model
    default - so an unpinned original flips back through the one visibility
    setting), then restore its place with the atomic order PUT. The
    pre-delete id list captured at delete time supplies the POSITION only;
    the order set itself is rebuilt from a fresh list read, so rows that
    left or arrived since the capture (a second delete's undo, another tab)
    cannot turn the PUT into a 400 order_mismatch. Quiet success - the
    reappearing row is the feedback. */
export function useUndoBookmarkDelete() {
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  return useMutation({
    mutationFn: async ({ bookmark, orderIds }: { bookmark: Bookmark; orderIds: number[] }) => {
      // Create payload per kind, exactly the fields the kind carries:
      // budget rows budget_id + currency_code and no params, account rows
      // account_id and no params, list rows params only - the create
      // validation rejects anything else. `?? undefined` drops the null
      // keys so axios omits them entirely.
      const payload: BookmarkCreateInput = {
        kind: bookmark.kind,
        name: bookmark.name,
        icon: bookmark.icon,
        color: bookmark.color,
      }
      if (bookmark.kind === 'budget') {
        payload.budget_id = bookmark.budget_id ?? undefined
        payload.currency_code = bookmark.currency_code ?? undefined
      } else if (bookmark.kind === 'account') {
        payload.account_id = bookmark.account_id ?? undefined
      } else {
        payload.params = bookmark.params
      }
      const created = await bookmarksApi.create(payload)
      if (!bookmark.is_pinned) {
        await bookmarksApi.setVisibility(created.id, { is_pinned: false })
      }
      const current = await bookmarksApi.list()
      const ids = current.map((b) => b.id).filter((id) => id !== created.id)
      const originalIndex = orderIds.indexOf(bookmark.id)
      const insertAt = originalIndex < 0 ? ids.length : Math.min(originalIndex, ids.length)
      ids.splice(insertAt, 0, created.id)
      await bookmarksApi.setOrder(ids)
      return created
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: bookmarksKey(workspace?.id) })
    },
  })
}
