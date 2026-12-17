import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { accountsApi, budgetsApi, currenciesApi, plannedTransactionsApi, recurringTransactionsApi, reportsApi, transactionsApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import type { AccountBalanceRow } from '../types'

// List hooks set refetchOnWindowFocus: 'always': each tab keeps its own
// query cache, so a mutation in another tab (or device) can't invalidate
// this one - and the app-wide 5-min staleTime marks the list "fresh", so
// the default focus refetch (stale-only) skips it. 'always' makes these
// cheap list GETs converge whenever the user looks at the tab again.

/** Active (non-archived) accounts for the current workspace. Pass
 *  `{ refetchOnMount: 'always' }` to refetch on every mount even when the
 *  cache entry is inside the staleTime - for a caller that must decide
 *  against the list's current contents (an archived-reference check), not
 *  against whatever a recent navigation left cached. */
export function useAccounts(includeArchived = false, opts?: { refetchOnMount?: 'always' }) {
  const { workspace } = useWorkspace()
  return useQuery({
    queryKey: wsKey(workspace?.id, ['accounts', includeArchived]),
    queryFn: () => accountsApi.list(includeArchived),
    refetchOnWindowFocus: 'always',
    ...(opts?.refetchOnMount === 'always' ? { refetchOnMount: 'always' as const } : {}),
  })
}

/** Currencies enabled in the current workspace. */
export function useEnabledCurrencies() {
  const { workspace } = useWorkspace()
  return useQuery({
    queryKey: wsKey(workspace?.id, ['enabled-currencies']),
    queryFn: () => currenciesApi.enabled(),
    refetchOnWindowFocus: 'always',
  })
}

/** Budgets for the current workspace. */
export function useBudgets(includeInactive = false) {
  const { workspace } = useWorkspace()
  return useQuery({
    queryKey: wsKey(workspace?.id, ['budgets', includeInactive]),
    queryFn: () => budgetsApi.list(includeInactive),
    refetchOnWindowFocus: 'always',
  })
}

/** Categories across all budgets of the workspace (cross-budget filter
 *  pickers). Same `refetchOnMount: 'always'` opt-in as useAccounts. */
export function useWorkspaceCategories(includeArchived = false, opts?: { refetchOnMount?: 'always' }) {
  const { workspace } = useWorkspace()
  return useQuery({
    queryKey: wsKey(workspace?.id, ['workspace-categories', includeArchived]),
    queryFn: () => budgetsApi.listAllCategories(includeArchived),
    refetchOnWindowFocus: 'always',
    ...(opts?.refetchOnMount === 'always' ? { refetchOnMount: 'always' as const } : {}),
  })
}

/** One transaction by id. Shares the ['transactions', 'detail', id] cache
 * entry with /new's copy query, so the family-wide ['transactions']
 * invalidations (form save, field save, list pages) refetch it too via
 * prefix matching. No refetchOnWindowFocus override: that flag is for the
 * cheap list GETs feeding dropdowns (file header above) - the detail query
 * keeps the app defaults, exactly like the copy query it shares the key with. */
export function useTransaction(id: number | null) {
  const { workspace } = useWorkspace()
  return useQuery({
    queryKey: wsKey(workspace?.id, ['transactions', 'detail', id]),
    queryFn: () => transactionsApi.get(id!),
    enabled: id != null,
  })
}

/** One recurring rule by id. Keyed under the ['recurring'] family prefix,
 * so the rule create/update invalidations refetch it through prefix
 * matching (the useTransaction shape). No refetchOnWindowFocus override,
 * for the same reason as useTransaction. */
export function useRecurringTransaction(id: number | null) {
  const { workspace } = useWorkspace()
  return useQuery({
    queryKey: wsKey(workspace?.id, ['recurring', 'detail', id]),
    queryFn: () => recurringTransactionsApi.get(id!),
    enabled: id != null,
  })
}

/** One planned transaction by id. Shares the ['planned', 'detail', id] cache
 * entry with /planned/new's copy query, so the family-wide ['planned']
 * invalidations refetch it too via prefix matching. Polls while a paid item
 * is still waiting for its transaction link: the execute endpoint marks the
 * item done first and a background task links the transaction, so a short
 * bounded poll lets an open surface catch the link without a reload. */
export function usePlannedTransaction(id: number | null) {
  const { workspace } = useWorkspace()
  return useQuery({
    queryKey: wsKey(workspace?.id, ['planned', 'detail', id]),
    queryFn: () => plannedTransactionsApi.get(id!),
    enabled: id != null,
    refetchInterval: (query) => {
      const item = query.state.data
      return item && item.status === 'done' && item.transaction_id === null && query.state.dataUpdateCount < 20 ? 1500 : false
    },
  })
}

/** Current balance per active account, keyed by account id - the cache entry
 *  the dashboard, the sidebar and the record pages already read, so every
 *  ['current-balances'] invalidation (a saved transaction or transfer, a set
 *  balance, a delete with Undo) refreshes the pickers too. Empty until the
 *  first response: a reader finds no entry and shows no value. Archived
 *  accounts are not in the report; a stored record that still names one
 *  finds no entry either. No focus-refetch override: the entry is shared with
 *  queries that keep the app defaults. */
export function useCurrentBalances(): Map<number, AccountBalanceRow> {
  const { workspace } = useWorkspace()
  const { data } = useQuery({
    queryKey: wsKey(workspace?.id, ['current-balances', false]),
    queryFn: () => reportsApi.currentBalances(false),
  })
  return useMemo(
    () => new Map((data?.accounts ?? []).map((row) => [row.account_id, row] as const)),
    [data],
  )
}

/** True when the workspace has more than one shown (non-hidden) currency
 *  (drives currency UI). Hidden currencies are out for new entries, so a
 *  second enabled-but-hidden currency does not make the UI multi-currency. */
export function useMultiCurrency(): boolean {
  const { data } = useEnabledCurrencies()
  return (data?.filter((c) => !c.is_hidden).length ?? 0) > 1
}

/**
 * Receipt-extraction availability. `enabled` means a parser is configured;
 * `reachable` means it is answering right now. `enabled` gates the
 * extraction-only affordances (the /new scan action, the attachment
 * extract buttons); the receipts surfaces stay reachable without it, so
 * stored receipts remain viewable while the scanner is off. `reachable`
 * never disables a control: capture stores the photo first and reads it
 * later, and attachment extraction queues work that the worker retries,
 * so it only tunes labels and status text.
 *
 * Refetched on an interval so the UI recovers on its own when the host returns;
 * the backend caches the underlying probe, so polling is cheap.
 *
 * `loaded` is false until the query has its first response. It is a different
 * fact from `enabled` being false: before the first answer nothing is known
 * about the scanner, while a false `enabled` is a definite "no parser is
 * configured". Surfaces that must not say "scanner off" on a guess read
 * `loaded` first.
 */
export function useExtractionConfig(): { enabled: boolean; reachable: boolean; loaded: boolean } {
  const { data } = useQuery({
    queryKey: ['extraction-config'],
    queryFn: () => transactionsApi.extractionConfig(),
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
    refetchOnWindowFocus: true,
  })
  return {
    enabled: data?.enabled ?? false,
    reachable: data?.reachable ?? false,
    loaded: data !== undefined,
  }
}
