import { useLayoutEffect, useRef } from 'react'
import { FileText } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { usePermissions } from '../../hooks/usePermissions'
import { useReceiptFile } from '../../hooks/useReceipts'

interface Props {
  receiptId: number
  /** `strip`: a fixed-height crop of the top of the photo. */
  mode: 'strip'
  className?: string
}

const WRAPPER_CLASS = {
  strip: 'h-40 w-full overflow-hidden rounded-sm bg-surface-muted',
}

// What an <img> can decode from the stored bytes. Anything else (a PDF, HEIC)
// gets no URL and shows the muted box.
const DRAWABLE_TYPES = ['image/jpeg', 'image/png', 'image/webp']

export default function ReceiptImage({ receiptId, mode, className }: Props) {
  const { t } = useTranslation('transactions')
  const { canWrite } = usePermissions()
  const fileQuery = useReceiptFile(receiptId, canWrite)
  const imageRef = useRef<HTMLImageElement>(null)
  const blob = fileQuery.data
  const drawable = blob !== undefined && DRAWABLE_TYPES.includes(blob.type)

  // The URL lives exactly as long as this effect run: created here, revoked
  // by the cleanup on a blob change and at unmount. Never in render, where a
  // second render pass would mint a URL nobody revokes. And never after
  // unmount, so a fetch that settles late leaves nothing behind.
  useLayoutEffect(() => {
    const image = imageRef.current
    if (!image || !blob || !drawable) return
    const url = URL.createObjectURL(blob)
    image.src = url
    return () => URL.revokeObjectURL(url)
  }, [blob, drawable])

  return (
    <div className={className ? `${WRAPPER_CLASS[mode]} ${className}` : WRAPPER_CLASS[mode]}>
      {drawable ? (
        <img ref={imageRef} alt={t('receipts.photoAlt')} className="h-full w-full object-cover object-top" />
      ) : fileQuery.isPending ? (
        <div className="h-full w-full animate-pulse" aria-hidden="true" />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-text-muted" aria-hidden="true">
          <FileText size={20} strokeWidth={1.5} />
        </div>
      )}
    </div>
  )
}
