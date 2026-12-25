import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { transactionsApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import type { TransactionAttachment } from '../types'
import { attachmentDownloadErrorMessage, triggerBrowserDownload } from '../utils/attachments'
import { getApiErrorMessage } from '../utils/errors'

/** Query key for one transaction's attachment list. */
export const transactionAttachmentsKey = (workspaceId: number | undefined, transactionId: number) =>
  wsKey(workspaceId, ['transaction-attachments', transactionId])

/** Query key for one attachment's cached blob object URL. */
export const attachmentBlobKey = (
  workspaceId: number | undefined,
  transactionId: number,
  attachmentId: number,
) => wsKey(workspaceId, ['attachment-blob', transactionId, attachmentId])

/** Attachment list for one transaction. */
export function useTransactionAttachments(transactionId: number) {
  const { workspace } = useWorkspace()
  return useQuery({
    queryKey: transactionAttachmentsKey(workspace?.id, transactionId),
    queryFn: () => transactionsApi.listAttachments(transactionId),
  })
}

/** Upload a receipt file to the transaction; refreshes the list on success. */
export function useUploadAttachment(transactionId: number) {
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  const { t } = useTranslation('transactions')
  return useMutation({
    mutationFn: (file: File) => transactionsApi.uploadAttachment(transactionId, file),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: transactionAttachmentsKey(workspace?.id, transactionId) })
      toast.success(t('attachments.added'))
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('attachments.uploadFailed'))),
  })
}

/**
 * Delete an attachment; refreshes the list and drops the deleted file's
 * cached blob entry on success.
 */
export function useDeleteAttachment(transactionId: number) {
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  const { t } = useTranslation('transactions')
  return useMutation({
    mutationFn: (attachmentId: number) => transactionsApi.deleteAttachment(transactionId, attachmentId),
    onSuccess: (_res, attachmentId) => {
      queryClient.invalidateQueries({ queryKey: transactionAttachmentsKey(workspace?.id, transactionId) })
      // The attachment can never be shown again; drop its blob cache entry
      // now. The object URL itself is reclaimed at document unload - bounded
      // by the per-transaction attachment caps.
      queryClient.removeQueries({ queryKey: attachmentBlobKey(workspace?.id, transactionId, attachmentId) })
      toast.success(t('attachments.removed'))
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('attachments.removeFailed'))),
  })
}

/**
 * Cached object URL for one attachment's bytes. The query mints the URL and
 * pins it in the cache; consumers must never revoke it.
 */
export function useAttachmentBlob(transactionId: number, attachmentId: number, enabled = true) {
  const { workspace } = useWorkspace()
  return useQuery({
    queryKey: attachmentBlobKey(workspace?.id, transactionId, attachmentId),
    queryFn: async () => {
      const blob = await transactionsApi.downloadAttachment(transactionId, attachmentId)
      return URL.createObjectURL(blob)
    },
    // Files are immutable (storage keys are uuid-hex) so they are never
    // stale. gcTime: Infinity is load-bearing: with the default 5-min gc a
    // dropped cache entry leaks its object URL and a remount mints a second
    // one for the same bytes.
    staleTime: Infinity,
    gcTime: Infinity,
    // Immutable files: automatic retries would only delay the retry-tile
    // fallback. Retry is the explicit tile click.
    retry: false,
    enabled,
  })
}

/**
 * Download an attachment to disk. Fetches the blob and downloads it via a
 * short-lived object URL that this mutation creates and revokes itself; the
 * lightbox download path instead reuses the query-cached URL and never
 * revokes.
 */
export function useAttachmentDownload(transactionId: number) {
  const { t } = useTranslation('transactions')
  return useMutation({
    mutationFn: async (a: TransactionAttachment) => {
      const blob = await transactionsApi.downloadAttachment(transactionId, a.id)
      const url = URL.createObjectURL(blob)
      triggerBrowserDownload(url, a.filename)
      URL.revokeObjectURL(url)
    },
    onSuccess: () => toast.success(t('attachments.downloaded')),
    onError: (error) =>
      toast.error(
        attachmentDownloadErrorMessage(error, {
          receiptGone: t('attachments.receiptGone'),
          storageUnavailable: t('attachments.storageUnavailable'),
          downloadFailed: t('attachments.downloadFailed'),
        }),
      ),
  })
}
