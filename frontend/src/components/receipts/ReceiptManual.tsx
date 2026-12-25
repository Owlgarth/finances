import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { AlertTriangle, Loader2, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'

import type { ReceiptDetail } from '../../types'
import { useAccounts, useBudgets, useEnabledCurrencies } from '../../hooks/useDomain'
import { useReceiptDeferredDelete } from '../../hooks/useDeferredDelete'
import { useRetryReceipt, useUploadReceipts } from '../../hooks/useReceipts'
import { useTransactionForm } from '../../hooks/useTransactionForm'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { RECEIPT_FILE_ACCEPT } from '../../utils/attachments'
import { getApiErrorMessage } from '../../utils/errors'
import FormPage from '../layout/FormPage'
import TransactionFormFields from '../transactions/TransactionFormFields'
import { destructiveButtonClass, primaryButtonClass, secondaryButtonClass } from '../common/formStyles'
import ReceiptImage from './ReceiptImage'
import { leaveThroughPaneGuard, useReceiptPaneGuard } from './ReceiptPaneGuardContext'

interface Props {
  receipt: ReceiptDetail
  /** The check screen replaces this view: nothing typed is left to hold, or the user chose the read values. */
  onShowCheck: () => void
  /** Called once a save went through, before the footer navigates away. The
   *  host owns the landing; the form only reports. */
  onSaved?: () => void
}

interface FormProps {
  receipt: ReceiptDetail
  onShowCheck: () => void
  /** Called once a save went through, before the footer navigates away. The
   *  host owns the landing; the form only reports. */
  onSaved?: () => void
  /** The node the shell's footer slot holds for this form. The footer is
   *  rendered into it; it is null on the first pass, before the slot is in
   *  the document. */
  footerHost: HTMLElement | null
}

// A text action: the Undo button's skin (the focus triple and the larger hit
// area on a coarse pointer), without its margin.
const textActionClass =
  'rounded-sm text-[13px] font-semibold text-primary hover:text-primary-hover disabled:opacity-50 disabled:cursor-not-allowed ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus touch-hit'

/** Hand entry for a receipt that no read has served yet: one that waits for
 *  the scanner, one the scanner could not read, or one the user chose to fill
 *  in rather than wait. The form starts empty with the plain-create defaults
 *  and saves through the receipt, so the stored photo goes onto the new
 *  transaction. It is kept only while it holds typed values: once a read has
 *  arrived, a pristine form gives way and a form with values offers the read. */
export default function ReceiptManual({ receipt, onShowCheck, onSaved }: Props) {
  const { t } = useTranslation('transactions')
  const navigate = useNavigate()
  const accounts = useAccounts()
  const budgets = useBudgets()
  const currencies = useEnabledCurrencies()
  // The form mounts once, with the reference lists in hand. The form hook
  // seeds its defaults on its first pass and fills a missing account or
  // budget in later, once the lists land: mounted before them, a form nobody
  // touched would read as edited and would never give way to the check screen.
  // Until then only the photo shows. The frame around both phases is one
  // mounted component on purpose: a change of view moves focus to this
  // heading, and the heading the page focused must still be the document's
  // heading once the form arrives. A second frame mounted in its place would
  // take the focus with it.
  const listsReady = accounts.data !== undefined && budgets.data !== undefined && currencies.data !== undefined
  const paneGuard = useReceiptPaneGuard()
  // The footer's buttons save through the form, so the footer is the form's own
  // and is rendered by it, into the node below. The node is read once it is in
  // the document (the callback ref hands it to state), never in the render that
  // creates it.
  const [footerHost, setFooterHost] = useState<HTMLDivElement | null>(null)
  // The back chevron asks before it abandons typed values, as the check
  // screen's does: the three-pane host's guard holds the form's unsaved-edits
  // state. On the receipt's full page the guard is null and Back goes straight
  // to the list, without asking.
  const handleClose = () => leaveThroughPaneGuard(paneGuard, () => navigate('/receipts'))
  return (
    <FormPage
      title={t('receipts.title')}
      onClose={handleClose}
      footer={listsReady ? <div ref={setFooterHost} /> : undefined}
    >
      <div className="flex flex-col gap-4">
        <ReceiptImage receiptId={receipt.id} mode="strip" />
        {listsReady && (
          <ManualForm key={receipt.id} receipt={receipt} onShowCheck={onShowCheck} onSaved={onSaved} footerHost={footerHost} />
        )}
      </div>
    </FormPage>
  )
}

function ManualForm({ receipt, onShowCheck, onSaved, footerHost }: FormProps) {
  const { t } = useTranslation('transactions')
  const navigate = useNavigate()
  const { isDesktop } = useBreakpoint()
  const txForm = useTransactionForm({
    open: true,
    // The server takes a hand-entered transaction from every open state.
    saveAsReceipt: { receiptId: receipt.id },
  })
  const paneGuard = useReceiptPaneGuard()

  // The scanner's read arrived while the user held typed values. From then on
  // the offer stays until they choose: a form cleared back to its defaults
  // afterwards is not swapped under them.
  const readArrived = receipt.state === 'ready' && receipt.result !== null
  const [readKept, setReadKept] = useState(false)
  const [readHandled, setReadHandled] = useState(false)
  const scannerRead = readKept && !readHandled
  const readNotice = scannerRead ? t('receipts.manual.scannerRead') : null

  const [saving, setSaving] = useState(false)
  const savePending = saving || txForm.isSaving

  const retryReceipt = useRetryReceipt()
  const { isUploading: retaking, items: retakeItems, upload } = useUploadReceipts()
  const scannerBusy = retaking || retryReceipt.isPending
  const retakeInputRef = useRef<HTMLInputElement>(null)

  // An upload outlives this view: the user may leave while it runs. The photo
  // still lands, but the old receipt is then left alone and nobody is pulled
  // to the new one.
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // A pristine form has nothing to hold: the check screen takes over the
  // moment the read arrives, as it does from the reading view. The page owns
  // the view switch, so it is told once this render has committed, never
  // during render.
  useEffect(() => {
    if (readArrived && !readKept && !txForm.isDirty) onShowCheck()
  }, [readArrived, readKept, txForm.isDirty, onShowCheck])

  // Hand entry reports its unsaved edits to the three-pane host, as the check
  // screen does, so every way out of the pane asks before it abandons typed
  // values. The guard is null on the receipt's full page: there the form's own
  // footer actions are the only ways out and they are deliberate choices, so
  // leaving stays ask-free. The report clears with the form: this component is
  // keyed per receipt, so a receipt swap unmounts it and the cleanup resets the
  // host's flag before the next form reports.
  useEffect(() => {
    paneGuard?.setDirty(txForm.isDirty)
    return () => paneGuard?.setDirty(false)
  }, [paneGuard, txForm.isDirty])

  const { request: requestDelete } = useReceiptDeferredDelete()

  const handleSave = async () => {
    setSaving(true)
    const { ok } = await txForm.submit()
    setSaving(false)
    if (!ok) return
    onSaved?.()
    // replace keeps the saved receipt's URL out of Back's path.
    navigate('/receipts', { replace: true })
  }

  // The receipt stays open for the scanner: nothing is saved and nothing is removed.
  const handleLeave = () => navigate('/receipts', { replace: true })

  const handleTryAgain = () => {
    // The mutation toasts nothing: a refused retry is reported here.
    retryReceipt.mutate(receipt.id, {
      onError: (error) => toast.error(getApiErrorMessage(error, t('receipts.manual.retryFailed'))),
    })
  }

  const handleRetakeFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    // Read the file before clearing the input: same-file reselect must fire
    // change again, and clearing drops the list.
    const file = event.target.files?.[0]
    if (retakeInputRef.current) retakeInputRef.current.value = ''
    if (!file) return
    // The upload hook toasts a failed file itself and resolves with what was
    // stored. Nothing stored: this receipt stays exactly as it is.
    const stored = await upload([file])
    if (!mountedRef.current || stored.length === 0) return
    // Only now, with the replacement stored, does this receipt go. It takes
    // the Delete button's Undo window, so a slip can still be reversed.
    requestDelete(receipt)
    navigate(`/receipts/${stored[0].id}`, { replace: true })
  }

  const handleDelete = () => {
    requestDelete(receipt)
    navigate('/receipts', { replace: true })
  }

  // The read arrived while the user held typed values: keep the form and
  // offer the read. The write lands on a value that disproves its own
  // guard, so it cannot loop.
  if (readArrived && !readKept && txForm.isDirty) setReadKept(true)

  const state = receipt.state
  const retakeItem = retakeItems[0]

  // Phone (<sm): stacked full-width buttons with the primary last; side by side from sm up.
  const footer = (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
      {state === 'waiting' && (
        <button
          type="button"
          onClick={handleLeave}
          disabled={savePending}
          className={`${secondaryButtonClass} max-sm:w-full`}
        >
          {t('receipts.manual.leaveForScanner')}
        </button>
      )}
      <button
        type="button"
        onClick={handleSave}
        disabled={savePending}
        className={`${primaryButtonClass} max-sm:w-full inline-flex items-center justify-center gap-1.5`}
      >
        {saving ? (
          <>
            <Loader2 size={13} className="animate-spin" aria-hidden="true" />
            {t('form.saving')}
          </>
        ) : (
          t('form.saveTransaction')
        )}
      </button>
    </div>
  )

  return (
    <>
      {footerHost !== null && createPortal(footer, footerHost)}
      {/* What the scanner is doing with this receipt. The slot keeps the height
          of one line while a note comes or goes, so the fields under it stay
          where the user left them. */}
      <div className="min-h-5 text-[11px] text-text-muted">
        {state === 'waiting' && <p>{t('receipts.manual.photoSavedNote')}</p>}
        {(state === 'queued' || state === 'reading') && <p>{t('receipts.stepReading')}</p>}
        {state === 'failed' && (
          <div className="bg-warning-bg border border-warning/40 rounded-sm p-3 text-xs text-warning-text">
            <p className="font-medium inline-flex items-center gap-1">
              <AlertTriangle size={14} strokeWidth={1.5} className="shrink-0" aria-hidden="true" />
              <span>{t('receipts.manual.couldNotRead')}</span>
            </p>
          </div>
        )}
      </div>
      {state === 'failed' && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => retakeInputRef.current?.click()}
            disabled={scannerBusy}
            aria-busy={retaking}
            className={`${secondaryButtonClass} inline-flex items-center gap-1.5`}
          >
            {retaking ? (
              <>
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                {t('receipts.uploading')}
              </>
            ) : (
              t('receipts.manual.retakePhoto')
            )}
          </button>
          <button type="button" onClick={handleTryAgain} disabled={scannerBusy} className={secondaryButtonClass}>
            {t('receipts.manual.tryAgain')}
          </button>
        </div>
      )}
      {retaking && retakeItem !== undefined && (
        <div className="bg-surface border border-border rounded-sm p-3">
          <div className="text-[13px] text-text truncate">{retakeItem.name}</div>
          <div className="h-1 bg-surface-muted mt-2 overflow-hidden">
            <div className="h-full bg-primary rounded-none transition-all" style={{ width: `${retakeItem.progress}%` }} />
          </div>
        </div>
      )}
      <div className="space-y-4">
        <TransactionFormFields key={txForm.sessionKey} form={txForm} hideAdjustment focusAmountOnMount={!isDesktop} />
      </div>
      {/* In the tree from the start, so the sentence arriving is what gets
          announced, once. Nothing here ever moves focus. */}
      <span className="sr-only" role="status" aria-live="polite">
        {readNotice}
      </span>
      {/* Under the fields, not above them and not in the footer: it arrives
          while the user may be typing, and nothing they look at may move. */}
      {scannerRead && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-muted">
          <span>{readNotice}</span>
          <span className="flex flex-wrap items-center gap-x-3">
            <button type="button" onClick={onShowCheck} disabled={savePending} className={textActionClass}>
              {t('receipts.manual.useWhatItRead')}
            </button>
            <button type="button" onClick={() => setReadHandled(true)} className={textActionClass}>
              {t('receipts.manual.keepMine')}
            </button>
          </span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button type="button" onClick={handleDelete} disabled={savePending} className={destructiveButtonClass}>
          <Trash2 size={14} strokeWidth={1.5} className="mr-1 inline" aria-hidden="true" /> {t('receipts.check.delete')}
        </button>
      </div>
      {/* Always mounted: the Retake button opens it. No `capture` attribute, so a
          phone offers the library, files and the camera, as the scan button does. */}
      <input
        ref={retakeInputRef}
        type="file"
        accept={RECEIPT_FILE_ACCEPT}
        className="hidden"
        onChange={(event) => void handleRetakeFiles(event)}
      />
    </>
  )
}

