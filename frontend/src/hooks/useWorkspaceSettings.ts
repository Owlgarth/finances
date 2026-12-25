import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { workspaceSettingsApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import type { WorkspaceSettingsPatch } from '../api/client'
import type {
  ChartSettingsChange,
  HomeLayoutSettings,
  HomeSectionKey,
  UserWorkspaceSettings,
  WidgetChartSettings,
} from '../types'

// Cache key for the user's per-workspace page defaults. Workspace-scoped
// (rows are personal per workspace): the key carries the workspace id
// (wsKey), so a switch can never serve another workspace's defaults, and
// WorkspaceContext's switch purge drops the left workspace's entry. It must
// NOT join userScopedQueryKeys in WorkspaceContext.tsx.

/** Query key for the user's page-defaults blob in one workspace. */
export const workspaceSettingsKey = (workspaceId: number | undefined) =>
  wsKey(workspaceId, ['workspace-settings'])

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
  const { workspace } = useWorkspace()
  return useQuery({
    queryKey: workspaceSettingsKey(workspace?.id),
    queryFn: () => workspaceSettingsApi.get(),
    staleTime: 5 * 60 * 1000,
  })
}

// Mutations own their invalidation; success/error copy lives with the
// consuming components (settings panel).

/** Persist changed page defaults (send only changed page keys); refetches
    the blob on success. The invalidation promise is returned from
    onSuccess, so mutateAsync (and mutate's callbacks) settle only after
    that refetch completes, and exactly one refetch runs per save - a
    second invalidateQueries of this key would cancel the first request
    mid-flight and start another, so callers must not re-invalidate. */
export function useUpdateWorkspaceSettings() {
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  return useMutation({
    mutationFn: (data: WorkspaceSettingsPatch) => workspaceSettingsApi.update(data),
    onSuccess: () => {
      return queryClient.invalidateQueries({ queryKey: workspaceSettingsKey(workspace?.id) })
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

// Chart-settings vocabularies, mirrored from backend workspaces/
// schemas.py's Chart* Literals (the client-side half of the backend's
// defensive read-parse, like every stored facet).
const CHART_RANGE_VALUES: readonly (3 | 6 | 12)[] = [3, 6, 12]
const CHART_TOP_N_VALUES: readonly (5 | 8 | 'all')[] = [5, 8, 'all']

/** Cap on the stored hidden-series list. Synced with backend
 *  workspaces/schemas.py CHART_HIDDEN_SERIES_MAX. */
const CHART_HIDDEN_SERIES_MAX = 12

/** Write-side currency-code shape (the backend's _CURRENCY_CODE_RE in
 *  workspaces/services.py; the read side degrades a malformed code to
 *  null instead of keeping it). */
const CURRENCY_CODE_PATTERN = /^[A-Z]{3,8}$/

/** Membership check - the stored-facet idiom (utils/pageDefaults.ts): a
 *  value outside the union reads as null. */
function oneOf<T extends string>(values: readonly T[], raw: unknown): T | null {
  return typeof raw === 'string' && (values as readonly string[]).includes(raw) ? (raw as T) : null
}

/** Stored chart-settings entry with every field re-checked against its
 *  vocabulary (the axios generic asserts the wire shape without
 *  validating it, and the blob is opaque versioned JSON that can predate
 *  a vocabulary change). The mirror of the backend's per-field loop in
 *  UserWorkspaceSettingsService._charts_or_none: every field present,
 *  an unknown value degrades to null (the widget keeps its built-in).
 *  Field list mirrors WidgetChartSettings - change the two together. */
export function normalizeChartEntry(raw: Partial<WidgetChartSettings> | undefined): WidgetChartSettings {
  const currency = raw?.currency
  const hidden = raw?.hidden_series
  const hiddenList = Array.isArray(hidden)
    ? [...new Set(hidden.filter((key): key is string => typeof key === 'string'))].slice(0, CHART_HIDDEN_SERIES_MAX)
    : null
  return {
    range: CHART_RANGE_VALUES.find((value) => value === raw?.range) ?? null,
    currency: typeof currency === 'string' && CURRENCY_CODE_PATTERN.test(currency) ? currency : null,
    view: oneOf(['chart', 'table'] as const, raw?.view),
    sort: oneOf(['attention', 'largest', 'name'] as const, raw?.sort),
    metric: oneOf(['spent', 'share', 'left'] as const, raw?.metric),
    top_n: CHART_TOP_N_VALUES.find((value) => value === raw?.top_n) ?? null,
    compare: oneOf(['previous', 'last_year', 'none'] as const, raw?.compare),
    scope: oneOf(['total', 'accounts'] as const, raw?.scope),
    hidden_series: hiddenList != null && hiddenList.length > 0 ? hiddenList : null,
    width: oneOf(['half', 'full'] as const, raw?.width),
  }
}

/** The complete home-facet patch body carrying one widget's
 *  chart-settings change: the stored sections and pins echo verbatim
 *  (the facet is a full replace), and the stored charts map carries the
 *  widget's entry with the change merged over it. The entry itself is
 *  also replaced WHOLE by the backend's page dump - an omitted field
 *  would reset to null - so the change merges over the normalized
 *  stored entry, never replaces it. */
export function homePatchWithCharts(
  settings: UserWorkspaceSettings,
  widgetKey: HomeSectionKey,
  change: ChartSettingsChange,
): { home: HomeLayoutSettings } {
  const charts: HomeLayoutSettings['charts'] = { ...settings.home.charts }
  charts[widgetKey] = { ...normalizeChartEntry(settings.home.charts?.[widgetKey]), ...change }
  return {
    home: {
      sections: settings.home.sections,
      charts,
      pinned_category_ids: settings.home.pinned_category_ids,
    },
  }
}

/**
 * One widget's stored chart settings and its writes. The chart settings
 * menus (ChartSettingsMenu via ChartCard) and the Customize sheet's
 * width choice both go through here: a change composes the COMPLETE
 * home body (homePatchWithCharts), writes optimistically so the menu
 * highlight and the chart redraw the moment a choice is tapped, and
 * rolls the cache back when the PATCH fails - the caller toasts.
 *
 * Like the pin writers, a write is refused while the blob is absent
 * from the cache (a blind write would echo null sections over a saved
 * layout): callers gate the affordances on `ready`, which tracks the
 * same query.
 */
export function useChartSettings(widgetKey: HomeSectionKey) {
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  const settingsKey = workspaceSettingsKey(workspace?.id)
  const { data: settings } = useWorkspaceSettings()

  const mutation = useMutation({
    mutationFn: (change: ChartSettingsChange) => {
      const stored = queryClient.getQueryData<UserWorkspaceSettings>(settingsKey)
      if (stored == null) return Promise.resolve(null)
      return workspaceSettingsApi.update(homePatchWithCharts(stored, widgetKey, change))
    },
    onMutate: async (change) => {
      await queryClient.cancelQueries({ queryKey: settingsKey })
      const previous = queryClient.getQueryData<UserWorkspaceSettings>(settingsKey)
      if (previous != null) {
        queryClient.setQueryData<UserWorkspaceSettings>(settingsKey, {
          ...previous,
          home: homePatchWithCharts(previous, widgetKey, change).home,
        })
      }
      return { previous }
    },
    onError: (_error, _change, context) => {
      if (context?.previous != null) queryClient.setQueryData(settingsKey, context.previous)
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: settingsKey })
    },
  })

  return {
    /** The blob is loaded: the settings affordances stay hidden until
     *  then. */
    ready: settings != null,
    /** The widget's stored chart settings, re-checked; null fields mean
     *  the widget's built-in defaults. */
    settings: normalizeChartEntry(settings?.home?.charts?.[widgetKey]),
    /** Persist one field change (rejects on failure - the caller owns
     *  the error toast). */
    change: mutation.mutateAsync,
    isPending: mutation.isPending,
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
  const { workspace } = useWorkspace()
  const settingsKey = workspaceSettingsKey(workspace?.id)
  const { data: settings } = useWorkspaceSettings()

  /** Replace the whole pin list - the pin-picker's draft write. */
  const setPinnedIds = (next: number[]) => {
    const stored = queryClient.getQueryData<UserWorkspaceSettings>(settingsKey)
    if (stored == null) return Promise.resolve()
    return update.mutateAsync(homePatchWithPins(stored, normalizePinnedCategoryIds(next)))
  }

  /** Add/remove one id; a no-op when the change is empty (already in the
   *  wanted state, or an append past the cap the normalizer dropped). */
  const togglePin = (categoryId: number) => {
    const stored = queryClient.getQueryData<UserWorkspaceSettings>(settingsKey)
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
    const stored = queryClient.getQueryData<UserWorkspaceSettings>(settingsKey)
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
