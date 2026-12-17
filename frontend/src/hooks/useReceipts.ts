import { useCallback, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient, UseQueryResult } from '@tanstack/react-query'
import axios from 'axios'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { receiptsApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import type { Receipt, ReceiptDetail, ReceiptListResponse, ReceiptState } from '../types'
import { usePermissions } from './usePermissions'
import { useExtractionConfig } from './useDomain'
import { getApiErrorMessage } from '../utils/errors'
import { reduceReceiptPhoto } from '../utils/imageResize'

/** Query key of the open-receipts list. The family prefix is
 *  [workspaceId, 'receipts']. */
export const receiptsListKey = (workspaceId: number | undefined) =>
  wsKey(workspaceId, ['receipts', 'list'])

export const receiptDetailKey = (workspaceId: number | undefined, id: number | null) =>
  wsKey(workspaceId, ['receipts', 'detail', id])

export const receiptFileKey = (workspaceId: number | undefined, id: number | null) =>
  wsKey(workspaceId, ['receipts', 'file', id])

const RECEIPT_POLL_MS = 5000
const RECEIPT_WAITING_POLL_MS = 30000

/** True while the server is still working on a receipt. */
function isReading(state: ReceiptState | undefined): boolean {
  return state === 'queued' || state === 'reading'
}

/** True while a receipt is parked for the scanner: its read can land at any beat. */
function isWaiting(state: ReceiptState | undefined): boolean {
  return state === 'waiting'
}

/**
 * Poll cadence of a receipts query: every 5 seconds while a read is in
 * progress, every 30 while anything is only waiting (the server's beat
 * re-queues waiting receipts, so a ready answer can arrive at any moment),
 * never otherwise. A 4xx answer (a receipt deleted in another tab) stops the
 * poll for good; a network or server error keeps it going, so one failed
 * request cannot freeze a view that is still waiting for a read.
 */
function pollMs(error: unknown, reading: boolean, waiting: boolean): number | false {
  if (!reading && !waiting) return false
  const status = axios.isAxiosError(error) ? error.response?.status : undefined
  if (status !== undefined && status >= 400 && status < 500) return false
  return reading ? RECEIPT_POLL_MS : RECEIPT_WAITING_POLL_MS
}

/**
 * Marks the receipts queries stale, except the photo bytes: a receipt's file
 * never changes under one id, so a family refetch would only download it again.
 */
export function invalidateReceipts(queryClient: QueryClient, workspaceId: number | undefined) {
  return queryClient.invalidateQueries({
    queryKey: wsKey(workspaceId, ['receipts']),
    predicate: (query) => query.queryKey[2] !== 'file',
  })
}

/** Open receipts with per-state counts. Polls every 5 s while any item is queued or
 *  reading, and every 30 s while any item is only waiting. */
export function useReceiptsList(enabled = true): UseQueryResult<ReceiptListResponse> {
  const { workspace } = useWorkspace()
  return useQuery({
    queryKey: receiptsListKey(workspace?.id),
    queryFn: () => receiptsApi.list(),
    enabled,
    refetchOnWindowFocus: 'always',
    refetchInterval: (query) => {
      const items = query.state.data?.items
      return pollMs(
        query.state.error,
        items?.some((r) => isReading(r.state)) ?? false,
        items?.some((r) => isWaiting(r.state)) ?? false,
      )
    },
  })
}

/**
 * One receipt by id. Polls every 5 s while it or any list receipt is queued or
 * reading, and every 30 s while anything is only waiting; then it stops.
 * A viewer gets no request (the query is gated on canWrite as well as on the id).
 */
export function useReceipt(id: number | null): UseQueryResult<ReceiptDetail> {
  const { canWrite } = usePermissions()
  const { workspace } = useWorkspace()
  // Subscribes to the shared list cache (no request of its own while another
  // observer already polls it): a read running anywhere keeps this detail fresh,
  // so a page left open on a waiting receipt switches by itself once it is read.
  const list = useReceiptsList(canWrite && id != null)
  const listBusy = list.data?.items.some((r) => isReading(r.state)) ?? false
  const listWaiting = list.data?.items.some((r) => isWaiting(r.state)) ?? false
  return useQuery({
    queryKey: receiptDetailKey(workspace?.id, id),
    queryFn: () => receiptsApi.get(id!),
    enabled: canWrite && id != null,
    refetchOnWindowFocus: 'always',
    refetchInterval: (query) =>
      pollMs(
        query.state.error,
        isReading(query.state.data?.state) || listBusy,
        isWaiting(query.state.data?.state) || listWaiting,
      ),
  })
}

/**
 * The stored bytes of one receipt. The cache holds the Blob and never pins an
 * object URL: the component that shows the photo owns the URL and revokes it.
 * The bytes are immutable, so the entry is never stale; the default gc time
 * applies so a dropped Blob can be collected.
 */
export function useReceiptFile(id: number | null, enabled = true): UseQueryResult<Blob> {
  const { workspace } = useWorkspace()
  return useQuery({
    queryKey: receiptFileKey(workspace?.id, id),
    queryFn: () => receiptsApi.file(id!),
    enabled: enabled && id != null,
    staleTime: Infinity,
    retry: false,
  })
}

export interface UploadItem {
  key: string
  file: File
  /** The name the user's file had; a failed upload is reported under it. */
  name: string
  /** 0 to 100 while uploading; 100 when done. */
  progress: number
  state: 'queued' | 'uploading' | 'done' | 'failed'
  receipt: Receipt | null
  /** The sentence of the failure toast; null unless the upload failed. */
  error: string | null
}

/**
 * Uploads photos and PDFs one after another. Each file is reduced first. One
 * failed file is named in one toast and the rest go on; the promise resolves
 * with the receipts that were stored, so callers never toast for these
 * failures a second time. Batches may overlap: one that starts while another
 * is running appends its rows beside it, and the uploading indicator stays on
 * until every running batch has settled; one that starts alone replaces the
 * rows the last batch left.
 */
export function useUploadReceipts(): {
  items: UploadItem[]
  isUploading: boolean
  upload: (files: File[]) => Promise<Receipt[]>
  reset: () => void
} {
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  const { t } = useTranslation('transactions')
  const [items, setItems] = useState<UploadItem[]>([])
  // Running-batch count, not a boolean: the first batch to settle must not
  // switch the indicator off under the others. The ref is the truth the async
  // upload closure reads; the state copy drives the render, since a ref
  // change alone re-renders nothing.
  const runningBatchesRef = useRef(0)
  const [runningBatches, setRunningBatches] = useState(0)

  const upload = useCallback(async (files: File[]): Promise<Receipt[]> => {
    const batchId = crypto.randomUUID()
    const batch: UploadItem[] = files.map((file, index) => ({
      key: `${batchId}:${index}`,
      file,
      name: file.name,
      progress: 0,
      state: 'queued',
      receipt: null,
      error: null,
    }))
    const patch = (key: string, changes: Partial<UploadItem>) => {
      setItems((current) => current.map((item) => (item.key === key ? { ...item, ...changes } : item)))
    }
    if (runningBatchesRef.current > 0) {
      setItems((current) => [...current, ...batch])
    } else {
      setItems(batch)
    }
    runningBatchesRef.current += 1
    setRunningBatches(runningBatchesRef.current)
    const saved: Receipt[] = []
    try {
      for (const item of batch) {
        patch(item.key, { state: 'uploading' })
        try {
          const photo = await reduceReceiptPhoto(item.file)
          const receipt = await receiptsApi.upload(photo, (progress) => patch(item.key, { progress }))
          saved.push(receipt)
          patch(item.key, { state: 'done', progress: 100, receipt })
        } catch (error) {
          const reason = getApiErrorMessage(error, '')
          const message = reason
            ? t('receipts.uploadFailedReason', { name: item.name, reason })
            : t('receipts.uploadFailed', { name: item.name })
          patch(item.key, { state: 'failed', error: message })
          toast.error(message)
        }
      }
    } finally {
      runningBatchesRef.current -= 1
      setRunningBatches(runningBatchesRef.current)
      await invalidateReceipts(queryClient, workspace?.id)
    }
    return saved
  }, [queryClient, workspace?.id, t])

  const reset = useCallback(() => setItems([]), [])

  return { items, isUploading: runningBatches > 0, upload, reset }
}

/** Queues another read; the receipt comes back through the refetch. */
export function useRetryReceipt() {
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  return useMutation({
    mutationFn: (receiptId: number) => receiptsApi.retry(receiptId),
    onSuccess: () => invalidateReceipts(queryClient, workspace?.id),
  })
}

/** Whether the receipts entry points (the Activity button, the add button's dot, the
 *  Home row) show, and how many receipts wait to be checked. They hide for viewers and
 *  while no parser is configured, unless receipts are already stored: those stay until
 *  someone saves or deletes them. Every caller reads the same two cache entries, so a
 *  caller that mounts with the others adds no request: a fetch already in flight is
 *  shared, and the window-focus refetch runs once per entry. */
export function useReceiptEntryPoints(): { visible: boolean; readyCount: number } {
  const { canWrite } = usePermissions()
  const { enabled: extractionEnabled } = useExtractionConfig()
  const { data } = useReceiptsList(canWrite)
  const hasReceipts = (data?.items.length ?? 0) > 0
  return { visible: canWrite && (extractionEnabled || hasReceipts), readyCount: data?.counts.ready ?? 0 }
}
