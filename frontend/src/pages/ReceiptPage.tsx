import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'

import type { ReceiptState } from '../types'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { usePermissions } from '../hooks/usePermissions'
import { useReceipt } from '../hooks/useReceipts'
import PageHeader from '../components/layout/PageHeader'
import ReceiptReading from '../components/receipts/ReceiptReading'
import ReceiptCheck from '../components/receipts/ReceiptCheck'
import ReceiptManual from '../components/receipts/ReceiptManual'
import { secondaryButtonClass } from '../components/common/formStyles'

/** What the page can show, and the heading each view carries. */
const VIEW_TITLE = {
  reading: 'receipts.photoSaved',
  check: 'receipts.stepReady',
  manual: 'receipts.title',
} as const

type ReceiptView = keyof typeof VIEW_TITLE

/** The view a receipt's state calls for; null until the receipt has loaded. */
function viewForState(state: ReceiptState | undefined): ReceiptView | null {
  switch (state) {
    case 'queued':
    case 'reading':
      return 'reading'
    case 'ready':
      return 'check'
    case 'waiting':
    case 'failed':
      return 'manual'
    default:
      return null
  }
}

export default function ReceiptPage() {
  const { t } = useTranslation('transactions')
  const { id: idParam } = useParams<{ id: string }>()
  const { workspace, isLoading: workspaceLoading } = useWorkspace()
  const { canWrite } = usePermissions()
  const receiptId = Number(idParam)
  const validId = Number.isInteger(receiptId) && receiptId > 0
  const receiptQuery = useReceipt(validId ? receiptId : null)
  const receipt = receiptQuery.data
  const stateView = viewForState(receipt?.state)

  // Which receipt the user asked to fill in by hand. Derived, not latched, so
  // it can never leak onto another receipt visited through the same route.
  const [handEntryFor, setHandEntryFor] = useState<number | null>(null)
  // The receipt whose hand entry gave way to its check screen: nothing typed
  // was left to hold when the read arrived, or the user chose the read values.
  const [releasedFor, setReleasedFor] = useState<number | null>(null)
  const handEntry = receipt !== undefined && handEntryFor === receipt.id && releasedFor !== receipt.id
  const view = stateView === null ? null : handEntry ? 'manual' : stateView
  const title = view === null ? t('receipts.title') : t(VIEW_TITLE[view])

  // The receipt this visit saved. Keyed like the hand-entry pick, so it never
  // covers another receipt visited through the same route.
  const [savedHereFor, setSavedHereFor] = useState<number | null>(null)

  const rootRef = useRef<HTMLDivElement>(null)
  // The view shown by the previous effect run. Written in the effect only.
  const shownViewRef = useRef<ReceiptView | null>(null)

  // A view that replaces another one takes focus: the control the user was
  // on left with the old view. The first view is the page arriving, not a
  // change, and moves nothing. DOM only.
  useEffect(() => {
    const previous = shownViewRef.current
    shownViewRef.current = view
    if (previous === null || view === null || previous === view) return
    const heading = rootRef.current?.querySelector('h1')
    if (!heading) return
    heading.tabIndex = -1
    heading.focus()
  }, [view])

  // Viewers (and workspace-less mounts) get no receipts: every receipts
  // endpoint answers them with a 403. Held through the workspace-loading
  // window so a legitimate member is not bounced by an unresolved role.
  if (!workspaceLoading && (!workspace || !canWrite)) {
    return <Navigate to="/" replace />
  }

  // A saved receipt is its transaction's attachment now. The exception is one
  // this visit saved: the footer has already committed the navigation to the
  // list or to the next receipt, and this page lives on until that commit
  // lands (the router swaps the route in a transition, after the URL). A
  // redirect from here would race that landing, and either can win. Nothing
  // renders meanwhile, so no control can take a second click.
  if (receipt?.state === 'saved') {
    if (savedHereFor === receipt.id) return null
    return (
      <Navigate to={receipt.transaction_id !== null ? `/transactions/${receipt.transaction_id}` : '/'} replace />
    )
  }

  if (!validId || receiptQuery.isError) {
    // A receipt that is not in this workspace says so, with a link to its list.
    return (
      <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
        <PageHeader title={t('receipts.title')} backTo="/receipts" />
        <p className="text-sm text-text-muted mb-4">{t('receipts.notFound')}</p>
        <Link to="/receipts" className={secondaryButtonClass}>
          {t('receipts.backToReceipts')}
        </Link>
      </div>
    )
  }

  // Hand entry is kept for the receipt it opened on, whether the state called
  // for it or the user asked: a read that ends while the user is typing must
  // not swap the form for another view. The write lands on a value that
  // disproves its own guard, so it cannot loop.
  if (view === 'manual' && receipt !== undefined && handEntryFor !== receipt.id) setHandEntryFor(receipt.id)

  return (
    <div ref={rootRef} className="p-6 max-sm:p-0 max-w-5xl mx-auto">
      {/* Announces a change of view once: its text changes with the view. */}
      {view !== null && (
        <span className="sr-only" role="status" aria-live="polite">
          {title}
        </span>
      )}
      {receipt !== undefined && view !== null ? (
        view === 'reading' ? (
          <ReceiptReading receipt={receipt} onFillByHand={() => setHandEntryFor(receipt.id)} />
        ) : view === 'check' ? (
          <ReceiptCheck key={receipt.id} receipt={receipt} onSaved={() => setSavedHereFor(receipt.id)} />
        ) : (
          <ReceiptManual key={receipt.id} receipt={receipt} onShowCheck={() => setReleasedFor(receipt.id)} />
        )
      ) : (
        <>
          <PageHeader title={t('receipts.title')} backTo="/receipts" />
          <div className="space-y-3 pt-2" aria-hidden="true">
            <div className="h-8 bg-surface-muted rounded-sm animate-pulse" />
            <div className="h-40 bg-surface-muted rounded-sm animate-pulse" />
          </div>
        </>
      )}
    </div>
  )
}
