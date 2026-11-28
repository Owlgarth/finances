import { useLayoutEffect, useRef, useState } from 'react'
import type { SyntheticEvent as ReactSyntheticEvent } from 'react'
import { ExternalLink, FileText, Loader2, Maximize } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import ReceiptImageViewer, { type ReceiptReadValue } from './ReceiptImageViewer'
import { usePermissions } from '../../hooks/usePermissions'
import { useReceiptFile } from '../../hooks/useReceipts'
import { isImage } from '../../utils/attachments'

interface Props {
  receiptId: number
  /** `strip`: a fixed-height preview with Enlarge. `pane`: the full view in the flow of the page. */
  mode: 'strip' | 'pane'
  className?: string
  /** Values the scanner read. The full view states them as the photo's text alternative. */
  readValues?: ReadonlyArray<ReceiptReadValue>
}

// Opens the stored bytes in a new tab, where a PDF shows in the browser's
// viewer. It reuses the URL this component owns, so nothing new needs revoking.
function openInNewTab(url: string) {
  const link = document.createElement('a')
  link.href = url
  link.target = '_blank'
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
}

export default function ReceiptImage({ receiptId, mode, className, readValues }: Props) {
  const { t } = useTranslation('transactions')
  const { canWrite } = usePermissions()
  const fileQuery = useReceiptFile(receiptId, canWrite)
  const urlRef = useRef<string | null>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  // A URL becomes render-visible only through a load event: the strip's photo
  // publishes it for the Enlarge overlay, the pane's loader for the inline
  // viewer. The mint itself stays in the effect below - state is never set
  // inside an effect.
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null)
  const [enlarged, setEnlarged] = useState(false)
  const blob = fileQuery.data
  const drawable = blob !== undefined && isImage(blob.type)
  const extra = className ? ` ${className}` : ''
  const box = mode === 'strip' ? 'h-40' : 'h-full'

  // The URL lives exactly as long as this effect run: created here, revoked
  // by the cleanup on a blob change and at unmount. Never in render, where a
  // second render pass would mint a URL nobody revokes. And never after
  // unmount, so a fetch that settles late leaves nothing behind. Minted for
  // every blob: the file tile's Open needs it even when nothing can draw it.
  useLayoutEffect(() => {
    if (!blob) return
    const url = URL.createObjectURL(blob)
    urlRef.current = url
    const image = imageRef.current
    if (image) image.src = url
    return () => {
      urlRef.current = null
      URL.revokeObjectURL(url)
    }
  }, [blob])

  // Publishes the effect-minted URL to the render: the img has the only
  // truth of it, and its load event is the moment the bytes are usable.
  const publishUrl = (e: ReactSyntheticEvent<HTMLImageElement>) => {
    setLoadedUrl(e.currentTarget.src)
  }

  if (!blob) {
    if (fileQuery.isError) {
      return (
        <button
          type="button"
          onClick={() => fileQuery.refetch()}
          disabled={fileQuery.isFetching}
          aria-label={t('receipts.retryLoading')}
          className={`flex ${box} w-full flex-col items-center justify-center gap-1 p-2 text-text-muted transition-colors hover:text-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus disabled:cursor-not-allowed${extra}`}
        >
          {fileQuery.isFetching ? <Loader2 size={20} className="animate-spin" /> : <FileText size={20} />}
          <span className="text-[10px] font-mono">{t('receipts.retryLoading')}</span>
        </button>
      )
    }
    return <div className={`${box} bg-surface-muted animate-pulse${extra}`} aria-hidden="true" />
  }

  if (!drawable) {
    // "PDF" or "HEIC": a format name, so data rather than UI text.
    const fileType = blob.type.split('/')[1]?.toUpperCase() ?? ''
    return (
      <div className={`${box} overflow-hidden border border-border bg-surface-hover rounded-sm${extra}`}>
        <button
          type="button"
          onClick={() => {
            if (urlRef.current) openInNewTab(urlRef.current)
          }}
          aria-label={t('receipts.openFileAria', { type: fileType })}
          className="flex h-full w-full flex-col items-center justify-center gap-1 p-2 text-text-muted transition-colors hover:text-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus"
        >
          <FileText size={20} />
          <span className="font-mono text-[10px]">{fileType}</span>
          <span className="inline-flex items-center gap-1 text-xs font-medium text-text">
            <ExternalLink size={14} strokeWidth={1.5} aria-hidden="true" />
            {t('receipts.openFile')}
          </span>
        </button>
      </div>
    )
  }

  if (mode === 'strip') {
    return (
      <>
        <button
          type="button"
          onClick={() => setEnlarged(true)}
          className={`relative block h-40 w-full overflow-hidden bg-surface-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus${extra}`}
        >
          {/* The head of a receipt carries the merchant, the date and the total. */}
          <img
            ref={imageRef}
            onLoad={publishUrl}
            aria-hidden="true"
            alt=""
            draggable={false}
            decoding="async"
            className="absolute inset-0 h-full w-full object-cover object-top"
          />
          <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-sm border border-border bg-surface px-2 py-1 text-xs font-medium text-text">
            <Maximize size={14} strokeWidth={1.5} aria-hidden="true" />
            {t('receipts.enlarge')}
          </span>
        </button>
        {enlarged && loadedUrl && (
          <ReceiptImageViewer src={loadedUrl} readValues={readValues} onClose={() => setEnlarged(false)} />
        )}
      </>
    )
  }

  return (
    <>
      {/* Hidden loader: mints nothing, only carries the effect-assigned URL
          and publishes it on load, so the viewer mounts on usable bytes. */}
      <img
        ref={imageRef}
        onLoad={publishUrl}
        aria-hidden="true"
        alt=""
        draggable={false}
        decoding="async"
        className="hidden"
      />
      {loadedUrl ? (
        <ReceiptImageViewer src={loadedUrl} readValues={readValues} className={className} />
      ) : (
        <div className={`${box} bg-surface-muted animate-pulse${extra}`} aria-hidden="true" />
      )}
    </>
  )
}
