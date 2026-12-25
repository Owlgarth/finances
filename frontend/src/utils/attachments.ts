import axios from 'axios'
import { getApiErrorMessage } from './errors'

/** Synced with backend transactions/attachments.py ALLOWED_CONTENT_TYPES. */
export const RECEIPT_FILE_ACCEPT = 'image/jpeg,image/png,image/heic,image/webp,application/pdf'

/**
 * Whether the browser can render this content type inline as an image.
 * HEIC is excluded: browsers cannot render it inline, so HEIC tiles take
 * the download path instead.
 */
export function isImage(contentType: string): boolean {
  return contentType.startsWith('image/') && contentType !== 'image/heic'
}

/**
 * The messages attachmentDownloadErrorMessage needs, pre-translated by the
 * caller. The util owns no translation keys, so it stays free of any one
 * namespace.
 */
export interface AttachmentDownloadErrorMessages {
  /** The receipt's file no longer exists on the server (404). */
  receiptGone: string
  /** File storage is temporarily unreachable (503). */
  storageUnavailable: string
  /** Fallback when neither status applies and the server sent no usable detail. */
  downloadFailed: string
}

// Blob error response bodies are Blobs, never parsed JSON, so
// getApiErrorMessage's `response.data.detail` read finds nothing. Branch on
// the HTTP status instead, then fall through to the generic helper.
export function attachmentDownloadErrorMessage(
  error: unknown,
  { receiptGone, storageUnavailable, downloadFailed }: AttachmentDownloadErrorMessages,
): string {
  if (axios.isAxiosError(error)) {
    if (error.response?.status === 404) return receiptGone
    if (error.response?.status === 503) return storageUnavailable
  }
  return getApiErrorMessage(error, downloadFailed)
}

// Programmatic <a download> click. Deliberately revoke-free: the caller owns
// the URL - the lightbox passes a query-cached URL that must never be revoked
// (revoking it would poison the thumbnail), while the download mutation
// creates and revokes its own short-lived URL around the call. Do not
// "simplify" this into a helper that always revokes.
export function triggerBrowserDownload(url: string, filename: string) {
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}
