import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { useNavigate } from 'react-router-dom'
import { Check, CloudOff, Loader2, ScanLine, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { Receipt } from '../../types'
import { useExtractionConfig } from '../../hooks/useDomain'
import { useUploadReceipts } from '../../hooks/useReceipts'
import { RECEIPT_FILE_ACCEPT } from '../../utils/attachments'
import { leaveThroughPaneGuard, useReceiptPaneGuard } from './ReceiptPaneGuardContext'
import { primaryButtonClass, secondaryButtonClass } from '../common/formStyles'

interface Props {
  /** `scan` is the first scan of a session; `scanAnother` sits on a receipt's reading view. */
  label?: 'scan' | 'scanAnother'
  variant?: 'primary' | 'secondary'
  /** After the batch, open the one receipt that was stored, or the receipts list when several were. Default true. */
  navigate?: boolean
  /** The receipts the batch stored: fewer than the files when some failed. Runs only while the button is mounted. */
  onUploaded?: (receipts: Receipt[]) => void
  /** The button was clicked, blurred or keyed: how a caller ends a highlight it asked for. */
  onInteract?: () => void
  /** Draws the static ring a deep link points at. It stays until the caller clears it. */
  highlighted?: boolean
  buttonRef?: RefObject<HTMLButtonElement | null>
  disabled?: boolean
  className?: string
}

// Button skin per variant, with the hover color its disabled state keeps.
const VARIANT_CLASS = {
  primary: { button: primaryButtonClass, disabledHover: 'disabled:hover:bg-primary' },
  secondary: { button: secondaryButtonClass, disabledHover: 'disabled:hover:bg-surface' },
}

export default function ScanReceiptButton({
  label = 'scan',
  variant = 'secondary',
  navigate: shouldNavigate = true,
  onUploaded,
  onInteract,
  highlighted = false,
  buttonRef,
  disabled = false,
  className,
}: Props) {
  const { t } = useTranslation('transactions')
  const navigate = useNavigate()
  const { reachable } = useExtractionConfig()
  const { items, isUploading, upload } = useUploadReceipts()
  // The three-pane host's guard, when the button sits in its tree (the receipts page's
  // header, a reading view beside the queue). Null on the full page and elsewhere.
  const paneGuard = useReceiptPaneGuard()
  const inputRef = useRef<HTMLInputElement>(null)

  // An upload outlives this button: the user may leave while it runs. The
  // photos still land, but nobody is pulled back to them afterwards.
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const handleFiles = async (files: FileList | null) => {
    // Read the list before clearing the input: same-file reselect must fire
    // change again, and clearing drops the list.
    const chosen = Array.from(files ?? [])
    if (inputRef.current) inputRef.current.value = ''
    if (chosen.length === 0) return
    const stored = await upload(chosen)
    if (!mountedRef.current) return
    onUploaded?.(stored)
    if (!shouldNavigate || stored.length === 0) return
    // Opening what was stored swaps the receipt shown in the three-pane host, so it
    // asks first while that host's form holds unsaved edits; everywhere else it
    // navigates at once.
    leaveThroughPaneGuard(paneGuard, () =>
      navigate(stored.length === 1 ? `/receipts/${stored[0].id}` : '/receipts'),
    )
  }

  // The scanner being off is said in the label, never only in a tooltip: the
  // photo is stored first and read once the scanner is back.
  const text = isUploading
    ? t('receipts.uploading')
    : reachable
      ? label === 'scanAnother'
        ? t('receipts.scanAnother')
        : t('receipts.scan')
      : t('receipts.scanScannerOff')
  const skin = VARIANT_CLASS[variant]

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled || isUploading}
        aria-busy={isUploading}
        onClick={() => {
          onInteract?.()
          // Synchronous on purpose: a chooser opened after an await is no
          // longer inside the user's gesture, and browsers block it.
          inputRef.current?.click()
        }}
        onBlur={onInteract}
        onKeyDown={onInteract}
        className={`${skin.button} ${skin.disabledHover} inline-flex items-center gap-1.5${highlighted ? ' outline-2 outline-offset-2 outline-border-focus' : ''}${className ? ` ${className}` : ''}`}
      >
        {isUploading ? (
          <Loader2 size={14} strokeWidth={1.5} className="animate-spin" aria-hidden="true" />
        ) : reachable ? (
          <ScanLine size={14} strokeWidth={1.5} aria-hidden="true" />
        ) : (
          <CloudOff size={14} strokeWidth={1.5} aria-hidden="true" />
        )}
        {text}
      </button>
      {/* Always mounted: it is what the click above opens. No `capture`
          attribute, so phones offer the library and files beside the camera. */}
      <input
        ref={inputRef}
        type="file"
        accept={RECEIPT_FILE_ACCEPT}
        multiple
        onChange={(e) => void handleFiles(e.target.files)}
        className="hidden"
      />
      {isUploading && (
        <div className="absolute right-0 top-full z-dropdown mt-1 w-64 max-w-[calc(100vw-2rem)] max-h-[280px] overflow-y-auto bg-surface border border-border rounded-sm p-3 space-y-2">
          {items.map((item) => (
            <div key={item.key} className="flex items-center gap-2">
              <span className="w-3.5 shrink-0 flex items-center justify-center" aria-hidden="true">
                {item.state === 'done' && <Check size={14} strokeWidth={1.5} className="text-positive" />}
                {item.state === 'failed' && <X size={14} strokeWidth={1.5} className="text-negative" />}
              </span>
              <div className="flex-1 min-w-0">
                <div className="text-[13px] text-text truncate">{item.name}</div>
                <div className="h-1 bg-surface-muted mt-2 overflow-hidden">
                  <div className="h-full bg-primary rounded-none transition-all" style={{ width: `${item.progress}%` }} />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
