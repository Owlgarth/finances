import { useRef, useState } from 'react'
import type { DragEvent, ReactNode } from 'react'
import type { Receipt } from '../../types'
import { useExtractionConfig } from '../../hooks/useDomain'
import { useUploadReceipts } from '../../hooks/useReceipts'

/**
 * A drag that ends without a drop can leave dragenter and dragleave unbalanced
 * (a cancelled drag, an element removed under the pointer), which would keep
 * the outline on. Every browser repeats dragover a few times a second while a
 * drag hovers, so the outline also gives up once those events stop.
 */
const DRAG_HEARTBEAT_MS = 1000

interface DropUploadZoneProps {
  /**
   * Called once the whole dropped batch has settled, with the receipts that
   * were stored: empty when every file failed (the upload hook already named
   * each failure in a toast). Not called when the page left while uploading.
   */
  onUploaded: (receipts: Receipt[]) => void
  children: ReactNode
}

/**
 * The payload of a drag that carries files, or null for anything else dragged
 * over the page (one of its own photos, a link): those never light the outline
 * and are never accepted.
 */
function fileDrag(e: DragEvent<HTMLDivElement>): DataTransfer | null {
  const data = e.dataTransfer
  return data && data.types.includes('Files') ? data : null
}

/**
 * Makes its children a drop target for receipt photos and PDFs and shows the
 * upload of the dropped files. Idle it draws nothing: the scan button is the
 * visible way to capture and a drag is only a shortcut. The dashed outline is
 * reserved transparent and only its colour and a tint change while a drag
 * hovers, so nothing moves when it appears.
 */
export default function DropUploadZone({ onUploaded, children }: DropUploadZoneProps) {
  // With no parser configured every capture affordance hides; a drop is one.
  const { enabled } = useExtractionConfig()
  const { items, isUploading, upload } = useUploadReceipts()
  const [dragging, setDragging] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  // dragenter and dragleave fire for every child the pointer crosses, so the
  // outline follows a depth counter instead of one pair of events.
  const depth = useRef(0)
  const heartbeat = useRef<number | undefined>(undefined)

  const endDrag = () => {
    depth.current = 0
    window.clearTimeout(heartbeat.current)
    setDragging(false)
  }

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    const data = enabled ? fileDrag(e) : null
    if (!data) return
    e.preventDefault()
    depth.current += 1
    setDragging(true)
  }

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    const data = enabled ? fileDrag(e) : null
    if (!data) return
    // A prevented dragover is what lets the drop land, here and on anything inside.
    e.preventDefault()
    data.dropEffect = 'copy'
    window.clearTimeout(heartbeat.current)
    heartbeat.current = window.setTimeout(endDrag, DRAG_HEARTBEAT_MS)
  }

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!fileDrag(e)) return
    depth.current = Math.max(0, depth.current - 1)
    if (depth.current === 0) endDrag()
  }

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    const data = enabled ? fileDrag(e) : null
    if (!data) return
    // Unprevented, the browser opens the dropped file in this tab.
    e.preventDefault()
    endDrag()
    const files = Array.from(data.files)
    if (files.length === 0) return
    const saved = await upload(files)
    // The user may have left the page while the batch ran: never pull them back.
    if (rootRef.current) onUploaded(saved)
  }

  return (
    // Idle and dragging are two complete class strings. The border is always
    // 2px and dashed, and the negative margin always parks it in the padding
    // of the page around this one, so wrapping the page moves nothing; only
    // the colour and the tint change.
    <div
      ref={rootRef}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={dragging
        ? '-m-0.5 border-2 border-dashed border-primary bg-surface-hover'
        : '-m-0.5 border-2 border-dashed border-transparent'}
    >
      {isUploading && (
        <div className="mb-4 bg-surface border border-border rounded-sm p-4">
          <div className="max-h-[280px] overflow-y-auto">
            {items.map((item) => (
              <div
                key={item.key}
                role="progressbar"
                aria-label={item.name}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={item.progress}
                className="min-w-0"
              >
                <div className={`text-[13px] truncate ${item.state === 'failed' ? 'text-negative' : 'text-text'}`}>
                  {item.name}
                </div>
                <div className="mt-1 h-1 bg-surface-muted rounded-none overflow-hidden">
                  <div
                    className={`h-full rounded-none transition-[width] duration-150 ${item.state === 'failed' ? 'bg-negative' : 'bg-primary'}`}
                    style={{ width: `${item.progress}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {children}
    </div>
  )
}
