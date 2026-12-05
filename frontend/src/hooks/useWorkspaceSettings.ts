import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { workspaceSettingsApi } from '../api/client'
import type { WorkspaceSettingsPatch } from '../api/client'
import type { HomeLayoutSettings, UserWorkspaceSettings } from '../types'

// Cache key for the user's per-workspace page defaults. Workspace-scoped
// (rows are personal per workspace): WorkspaceContext's switch purge removes
// it with the other workspace keys, so the switched-into workspace refetches
// its own defaults. It must NOT join userScopedQueryKeys in
// WorkspaceContext.tsx.

/** Query key for the user's page-defaults blob in the current workspace. */
export const workspaceSettingsKey = ['workspace-settings'] as const

/**
 * The user's per-workspace page defaults. No `enabled` param - every caller
 * is a workspace-gated page (the useBookmarks workspace-less sites,
 * Sidebar/BottomNav, read no page defaults), matching the unconditional
 * ambient page queries (useAccounts precedent). `data === undefined`
 * (loading or errored) is a normal state, not an error surface: consumers
 * resolve every facet to the page built-ins through utils/pageDefaults.ts.
 * staleTime mirrors UserPreferencesContext (5 min); refetchOnWindowFocus
 * keeps the app default (stale-only) - the blob feeds no dropdown, and
 * pages read it once per mount.
 */
export function useWorkspaceSettings() {
  return useQuery({
    queryKey: workspaceSettingsKey,
    queryFn: () => workspaceSettingsApi.get(),
    staleTime: 5 * 60 * 1000,
  })
}

// Mutations own their invalidation; success/error copy lives with the
// consuming components (settings panel).

/** Persist changed page defaults (send only changed page keys); refetches
    the blob on success. */
export function useUpdateWorkspaceSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (data: WorkspaceSettingsPatch) => workspaceSettingsApi.update(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: workspaceSettingsKey })
    },
  })
}

/** Max pinned categories on the home facet. Synced with backend
 *  workspaces/schemas.py PINNED_CATEGORY_MAX - the PATCH 422s a fifth
 *  id, so every client write caps before sending. */
export const MAX_PINNED_CATEGORIES = 4

/** The stored pinned category ids, re-checked client-side like every
 *  stored facet (the blob is opaque versioned JSON that can predate a
 *  change): positive integer ids only (a number type check also excludes
 *  bool), deduped preserving first occurrence, capped at
 *  MAX_PINNED_CATEGORIES. The mirror of
 *  UserWorkspaceSettingsService._pinned_ids_or_none (backend
 *  workspaces/services.py) - that helper's "nothing valid -> no
 *  preference" convention stays on the write seam below, where an empty
 *  list stores as null. */
export function normalizePinnedCategoryIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<number>()
  for (const item of raw) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item <= 0) continue
    if (seen.has(item)) continue
    seen.add(item)
    if (seen.size >= MAX_PINNED_CATEGORIES) break
  }
  return [...seen]
}

/** The complete home-facet patch body carrying a new pins list: the
 *  stored sections and charts echo verbatim, because the backend
 *  replaces the home page WHOLE on every PATCH - an omitted sub-facet
 *  would reset to null and silently wipe the saved layout or the chart
 *  settings. An empty pins list stores as null (no preference - the
 *  backend's write schema normalizes [] to null too). */
export function homePatchWithPins(settings: UserWorkspaceSettings, pins: number[]): { home: HomeLayoutSettings } {
  return {
    home: {
      sections: settings.home.sections,
      charts: settings.home.charts,
      pinned_category_ids: pins.length > 0 ? pins : null,
    },
  }
}

/**
 * Pin state and writes for the pinned-categories widget and the budget
 * page's category menus. Pins are personal member settings (every role
 * manages its own; the backend applies no role gate - the user+workspace
 * filter is the isolation), stored on the home facet's
 * pinned_category_ids, so they follow the person across devices.
 *
 * Every write composes its list from the CURRENT cached blob, read at
 * write time inside the handler - never from the render closure - so two
 * writes landing in one render gap (two rapid category deletes) cannot
 * resurrect each other's removals. A write is refused while the blob is
 * absent from the cache (a blind write would echo null sections over a
 * saved layout): callers gate the affordances on `ready`, which tracks
 * the same query.
 */
export function usePinnedCategoryIds() {
  const queryClient = useQueryClient()
  const update = useUpdateWorkspaceSettings()
  const { data: settings } = useWorkspaceSettings()

  /** Replace the whole pin list - the pin-picker's draft write. */
  const setPinnedIds = (next: number[]) => {
    const stored = queryClient.getQueryData<UserWorkspaceSettings>(workspaceSettingsKey)
    if (stored == null) return Promise.resolve()
    return update.mutateAsync(homePatchWithPins(stored, normalizePinnedCategoryIds(next)))
  }

  /** Add/remove one id; a no-op when the change is empty (already in the
   *  wanted state, or an append past the cap the normalizer dropped). */
  const togglePin = (categoryId: number) => {
    const stored = queryClient.getQueryData<UserWorkspaceSettings>(workspaceSettingsKey)
    if (stored == null) return Promise.resolve()
    const current = normalizePinnedCategoryIds(stored.home.pinned_category_ids)
    const next = current.includes(categoryId)
      ? current.filter((id) => id !== categoryId)
      : [...current, categoryId]
    if (next.length === current.length) return Promise.resolve()
    return update.mutateAsync(homePatchWithPins(stored, next))
  }

  /** Remove one id (the budget page's delete/merge cleanups); a no-op
   *  when the id is not pinned, so deleting an unpinned category never
   *  writes. */
  const removePin = (categoryId: number) => {
    const stored = queryClient.getQueryData<UserWorkspaceSettings>(workspaceSettingsKey)
    if (stored == null) return Promise.resolve()
    const current = normalizePinnedCategoryIds(stored.home.pinned_category_ids)
    if (!current.includes(categoryId)) return Promise.resolve()
    return update.mutateAsync(homePatchWithPins(stored, current.filter((id) => id !== categoryId)))
  }

  return {
    /** The blob is loaded: write affordances stay hidden until then. */
    ready: settings != null,
    /** The effective pin list for rendering (render-time truth; the
     *  writes re-read the cache at call time). */
    pinnedIds: normalizePinnedCategoryIds(settings?.home?.pinned_category_ids),
    isPending: update.isPending,
    setPinnedIds,
    togglePin,
    removePin,
  }
}
