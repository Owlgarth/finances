import { useCallback, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient, UseQueryResult } from '@tanstack/react-query'
import axios from 'axios'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { receiptsApi } from '../api/client'
import type { Receipt, ReceiptDetail, ReceiptListResponse, ReceiptState } from '../types'
import { usePermissions } from './usePermissions'
import { useExtractionConfig } from './useDomain'
import { getApiErrorMessage } from '../utils/errors'
import { reduceReceiptPhoto } from '../utils/imageResize'

/** Query key of the open-receipts list. The family prefix is ['receipts']. */
export const receiptsListKey = ['receipts', 'list'] as const

export const receiptDetailKey = (id: number | null) => ['receipts', 'detail', id] as const

export const receiptFileKey = (id: number | null) => ['receipts', 'file', id] as const

const RECEIPT_POLL_MS = 5000

/** True while the server is still working on a receipt. */
function isReading(state: ReceiptState | undefined): boolean {
  return state === 'queued' || state === 'reading'
}

/**
 * Poll cadence of a receipts query: every 5 seconds while a read is in
 * progress, never otherwise. A 4xx answer (a receipt deleted in another tab)
 * stops the poll for good; a network or server error keeps it going, so one
 * failed request cannot freeze a view that is still waiting for a read.
 */
function pollMs(error: unknown, reading: boolean): number | false {
  if (!reading) return false
  const status = axios.isAxiosError(error) ? error.response?.status : undefined
  return status !== undefined && status >= 400 && status < 500 ? false : RECEIPT_POLL_MS
}

/**
 * Marks the receipts queries stale, except the photo bytes: a receipt's file
 * never changes under one id, so a family refetch would only download it again.
 */
export function invalidateReceipts(queryClient: QueryClient) {
  return queryClient.invalidateQueries({
    queryKey: ['receipts'],
    predicate: (query) => query.queryKey[1] !== 'file',
  })
}

/** Open receipts with per-state counts. Polls every 5 s while any item is queued or reading. */
export function useReceiptsList(enabled = true): UseQueryResult<ReceiptListResponse> {
  return useQuery({
    queryKey: receiptsListKey,
    queryFn: () => receiptsApi.list(),
    enabled,
    refetchOnWindowFocus: 'always',
    refetchInterval: (query) => pollMs(query.state.error, query.state.data?.items.some((r) => isReading(r.state)) ?? false),
  })
}

/**
 * One receipt by id. Polls every 5 s while it is queued or reading, then stops.
 * A viewer gets no request (the query is gated on canWrite as well as on the id).
 */
export function useReceipt(id: number | null): UseQueryResult<ReceiptDetail> {
  const { canWrite } = usePermissions()
  // Subscribes to the shared list cache (no request of its own while another
  // observer already polls it): a read running anywhere keeps this detail fresh,
  // so a page left open on a waiting receipt switches by itself once it is read.
  const list = useReceiptsList(canWrite && id != null)
  const listBusy = list.data?.items.some((r) => isReading(r.state)) ?? false
  return useQuery({
    queryKey: receiptDetailKey(id),
    queryFn: () => receiptsApi.get(id!),
    enabled: canWrite && id != null,
    refetchOnWindowFocus: 'always',
    refetchInterval: (query) =>
      pollMs(query.state.error, isReading(query.state.data?.state) || listBusy),
  })
}

/**
 * The stored bytes of one receipt. The cache holds the Blob and never pins an
 * object URL: the component that shows the photo owns the URL and revokes it.
 * The bytes are immutable, so the entry is never stale; the default gc time
 * applies so a dropped Blob can be collected.
 */
export function useReceiptFile(id: number | null, enabled = true): UseQueryResult<Blob> {
  return useQuery({
    queryKey: receiptFileKey(id),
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
 * failures a second time. A new batch replaces the rows of the previous one.
 */
export function useUploadReceipts(): {
  items: UploadItem[]
  isUploading: boolean
  upload: (files: File[]) => Promise<Receipt[]>
  reset: () => void
} {
  const queryClient = useQueryClient()
  const { t } = useTranslation('transactions')
  const [items, setItems] = useState<UploadItem[]>([])
  const [isUploading, setIsUploading] = useState(false)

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
    setItems(batch)
    setIsUploading(true)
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
      setIsUploading(false)
      await invalidateReceipts(queryClient)
    }
    return saved
  }, [queryClient, t])

  const reset = useCallback(() => setItems([]), [])

  return { items, isUploading, upload, reset }
}

/** Queues another read; the receipt comes back through the refetch. */
export function useRetryReceipt() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (receiptId: number) => receiptsApi.retry(receiptId),
    onSuccess: () => invalidateReceipts(queryClient),
  })
}

/** Deletes a receipt and drops its detail and photo cache entries. */
export function useDeleteReceipt() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (receiptId: number) => receiptsApi.remove(receiptId),
    onSuccess: (_result, receiptId) => {
      queryClient.removeQueries({ queryKey: receiptDetailKey(receiptId) })
      queryClient.removeQueries({ queryKey: receiptFileKey(receiptId) })
      return invalidateReceipts(queryClient)
    },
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
