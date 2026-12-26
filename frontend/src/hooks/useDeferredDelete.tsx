import { useCallback, useSyncExternalStore } from 'react'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { getApiBaseUrl, getAuthToken, favoritesApi, receiptsApi, transactionsApi, transfersApi } from '../api/client'
import { queryClient } from '../api/queryClient'
import { wsKey } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import type { Favorite, Receipt, Transaction, Transfer } from '../types'
import { invalidateReceipts, receiptDetailKey, receiptFileKey } from './useReceipts'
import { getApiErrorMessage } from '../utils/errors'
import UndoToast from '../components/common/UndoToast'

/** How long the Undo window holds the delete request back. The delete is
 *  only DELAYED client-side - once the request is sent it is unrecoverable,
 *  so every path that sends it must also dismiss the Undo toast (a dead
 *  Undo button must never outlive the pending item). */
const UNDO_WINDOW_MS = 5000

export interface DeferredDeleteConfig<T extends { id: number }> {
  /** Sends the real DELETE (axios). */
  commit: (item: T) => Promise<unknown>
  /** Query keys invalidated once the commit succeeds. */
  invalidationKeys: Array<readonly unknown[]>
  /** Toast copy: title and restore-on-reject fallback. */
  messages: { deleted: string; rejected: string }
  /** Path appended to getApiBaseUrl() for the pagehide keepalive flush. */
  keepalivePath: (item: T) => string
}

interface PendingEntry<T extends { id: number }> {
  item: T
  timer: ReturnType<typeof setTimeout>
  toastId: string
  config: DeferredDeleteConfig<T>
}

/** The store's externally visible surface (the hook's subscription seam). */
interface DeferredDeleteStore<T extends { id: number }> {
  subscribe: (listener: () => void) => () => void
  getPendingId: () => number | null
  request: (item: T, config: DeferredDeleteConfig<T>) => void
}

/** One pending slot per entity family, at module scope: the window must
 *  survive route changes (the record pages arm it and navigate back to the
 *  list at once; the list pages read pendingId to keep the row hidden -
 *  a useState-in-component slot would die with the record page's unmount).
 *  A second request flushes the first, so a single slot - never a set. */
function createDeferredDeleteStore<T extends { id: number }>(): DeferredDeleteStore<T> {
  let pending: PendingEntry<T> | null = null
  let flushedKeys: Array<readonly unknown[]> | null = null
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach((l) => l())
  const subscribe = (l: () => void) => {
    listeners.add(l)
    return () => { listeners.delete(l) }
  }
  const getPendingId = (): number | null => pending?.item.id ?? null

  const clearPending = () => {
    if (!pending) return
    clearTimeout(pending.timer)
    pending = null
    notify()
  }

  /** Commit now: timer expiry, a second request, or a page-teardown flush.
   *  The row is restored reactively the moment pending clears - on
   *  rejection that IS the restore, so the error toast is the only extra
   *  work. */
  const commitNow = async () => {
    const entry = pending
    if (!entry) return
    clearPending()
    toast.dismiss(entry.toastId)
    try {
      await entry.config.commit(entry.item)
      entry.config.invalidationKeys.forEach((key) =>
        queryClient.invalidateQueries({ queryKey: key }))
    } catch (error) {
      toast.error(getApiErrorMessage(error, entry.config.messages.rejected))
    }
  }

  /** Undo restores: no request was sent, so clearing the slot is the whole
   *  action - hosts reading pendingId re-show the row. */
  const undo = () => {
    if (!pending) return
    toast.dismiss(pending.toastId)
    clearPending()
  }

  const request = (item: T, config: DeferredDeleteConfig<T>) => {
    if (pending) void commitNow() // a second delete flushes the first
    const toastId = toast.success(
      <UndoToast message={config.messages.deleted} onUndo={undo} />,
      { duration: UNDO_WINDOW_MS },
    )
    const timer = setTimeout(() => void commitNow(), UNDO_WINDOW_MS)
    pending = { item, timer, toastId, config }
    notify()
  }

  /** Page teardown flush. axios cannot outlive the page, so this is a
   *  keepalive fetch. The token is read AT flush time (a stale closure
   *  over a null token silently drops the delete). Best effort: on
   *  return-from-hidden the flushed keys are invalidated so the visible
   *  state converges (list hooks also refetch on focus). */
  const flushForPageHide = () => {
    const entry = pending
    if (!entry) return
    clearPending()
    toast.dismiss(entry.toastId)
    flushedKeys = entry.config.invalidationKeys
    const token = getAuthToken()
    if (!token) return
    void fetch(`${getApiBaseUrl()}${entry.config.keepalivePath(entry.item)}`, {
      method: 'DELETE',
      keepalive: true,
      credentials: 'include',
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => { /* teardown is best effort */ })
  }

  // Registered once per store, at module scope - never per mount, so
  // StrictMode's simulated unmount can never double-fire them, and no
  // unmount cleanup exists anywhere in this module. pagehide covers tab
  // close; visibilitychange->hidden covers mobile Safari app-switch,
  // where pagehide alone is unreliable.
  window.addEventListener('pagehide', flushForPageHide)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushForPageHide()
    } else if (flushedKeys) {
      flushedKeys.forEach((key) => queryClient.invalidateQueries({ queryKey: key }))
      flushedKeys = null
    }
  })

  return { subscribe, getPendingId, request }
}

const transactionStore = createDeferredDeleteStore<Transaction>()
const transferStore = createDeferredDeleteStore<Transfer>()
const receiptStore = createDeferredDeleteStore<Receipt>()
const favoriteStore = createDeferredDeleteStore<Favorite>()

/** Deferred delete for one entity family. `pendingId` is reactive: hosts
 *  filter it out of the rendered list and thread it into totals strips;
 *  Undo / a rejected commit null it and the row returns on its own. */
function useDeferredDelete<T extends { id: number }>(
  store: DeferredDeleteStore<T>,
  config: DeferredDeleteConfig<T>,
) {
  const pendingId = useSyncExternalStore(store.subscribe, store.getPendingId)
  // The config object is rebuilt every render (it carries t() strings), so
  // request's identity changes with it - fine: request is only ever called
  // from event handlers, never an effect or a dep.
  const request = useCallback((item: T) => store.request(item, config), [store, config])
  return { request, pendingId }
}

/** Transactions. The full invalidation set: deleting changes the account
 *  balance exactly as editing does, so all three keys (list family,
 *  current balances, per-account balance) refetch on commit. */
export function useTransactionDeferredDelete() {
  const { t } = useTranslation('transactions')
  const { workspace } = useWorkspace()
  return useDeferredDelete(transactionStore, {
    commit: (tx) => transactionsApi.delete(tx.id),
    invalidationKeys: [
      wsKey(workspace?.id, ['transactions']),
      wsKey(workspace?.id, ['current-balances']),
      wsKey(workspace?.id, ['account-balance']),
    ],
    messages: { deleted: t('deleted'), rejected: t('deleteRejected') },
    keepalivePath: (tx) => `/transactions/${tx.id}`,
  })
}

/** Transfers: the same three-key set (both balance ends move on delete). */
export function useTransferDeferredDelete() {
  const { t } = useTranslation('transfers')
  const { workspace } = useWorkspace()
  return useDeferredDelete(transferStore, {
    commit: (tr) => transfersApi.delete(tr.id),
    invalidationKeys: [
      wsKey(workspace?.id, ['transfers']),
      // A planned item that this transfer paid is due again.
      wsKey(workspace?.id, ['planned']),
      wsKey(workspace?.id, ['current-balances']),
      wsKey(workspace?.id, ['account-balance']),
    ],
    messages: { deleted: t('toast.deleted'), rejected: t('toast.deleteRejected') },
    keepalivePath: (tr) => `/transfers/${tr.id}`,
  })
}

/** Receipts. Deleting one is the only way its photo is removed before it is
 *  saved, so it takes the same Undo window as a transaction. The cache work
 *  runs in commit and invalidationKeys stays empty: a key list here would
 *  invalidate a second time and restart the refetch the first call began. */
export function useReceiptDeferredDelete() {
  const { t } = useTranslation('transactions')
  const { workspace } = useWorkspace()
  return useDeferredDelete(receiptStore, {
    commit: async (receipt) => {
      await receiptsApi.remove(receipt.id)
      // Dropped only after the DELETE succeeded, so a revisit of the
      // receipt's URL never renders a deleted receipt from cache.
      queryClient.removeQueries({ queryKey: receiptDetailKey(workspace?.id, receipt.id) })
      queryClient.removeQueries({ queryKey: receiptFileKey(workspace?.id, receipt.id) })
      // Every receipts family except the photo bytes, which never change
      // under one id. Not awaited: a slow refetch must never turn a done
      // DELETE into the "could not delete" toast.
      void invalidateReceipts(queryClient, workspace?.id)
    },
    invalidationKeys: [],
    messages: { deleted: t('receipts.check.deleted'), rejected: t('receipts.check.deleteRejected') },
    keepalivePath: (receipt) => `/receipts/${receipt.id}`,
  })
}

/** Favorites. Deleting one touches nothing else (no transaction reads a
 *  favorite), so only the list family refetches on commit. The Undo copy
 *  lives in the settings namespace - the manage section is the delete's
 *  only surface. */
export function useFavoriteDeferredDelete() {
  const { t } = useTranslation('settings')
  const { workspace } = useWorkspace()
  return useDeferredDelete(favoriteStore, {
    commit: (favorite) => favoritesApi.delete(favorite.id),
    invalidationKeys: [wsKey(workspace?.id, ['favorites'])],
    messages: { deleted: t('favorites.deleted'), rejected: t('favorites.deleteRejected') },
    keepalivePath: (favorite) => `/favorites/${favorite.id}`,
  })
}
