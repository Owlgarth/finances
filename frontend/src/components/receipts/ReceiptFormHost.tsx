import { useEffect, useRef, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'

import type { ReceiptDetail, ReceiptState } from '../../types'
import ReceiptReading from './ReceiptReading'
import ReceiptCheck from './ReceiptCheck'
import ReceiptManual from './ReceiptManual'

/** What the host can show, and the heading each view carries. */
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

interface ReceiptFormHostProps {
  receipt: ReceiptDetail
}

/** One receipt's form, as its state calls for: the photo-reading view, the check screen
 *  or hand entry. Shared by the receipt's full page and the three-pane host's form pane,
 *  so both show a receipt the same way; the callers key it by receipt id, so its latches
 *  only ever hold the current id or null. */
export default function ReceiptFormHost({ receipt }: ReceiptFormHostProps) {
  const { t } = useTranslation('transactions')
  const stateView = viewForState(receipt.state)

  // Which receipt the user asked to fill in by hand. Derived, not latched, so
  // it can never leak onto another receipt visited through the same host.
  const [handEntryFor, setHandEntryFor] = useState<number | null>(null)
  // The receipt whose hand entry gave way to its check screen: nothing typed
  // was left to hold when the read arrived, or the user chose the read values.
  const [releasedFor, setReleasedFor] = useState<number | null>(null)
  const handEntry = handEntryFor === receipt.id && releasedFor !== receipt.id
  const view = stateView === null ? null : handEntry ? 'manual' : stateView
  const title = view === null ? t('receipts.title') : t(VIEW_TITLE[view])

  // The receipt this visit saved. Keyed like the hand-entry pick, so it never
  // covers another receipt visited through the same host.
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

  // A saved receipt is its transaction's attachment now. The exception is one
  // this visit saved: the footer has already committed the navigation to the
  // list or to the next receipt, and this host lives on until that commit
  // lands (the router swaps the route in a transition, after the URL). A
  // redirect from here would race that landing, and either can win. Nothing
  // renders meanwhile, so no control can take a second click.
  if (receipt.state === 'saved') {
    if (savedHereFor === receipt.id) return null
    return (
      <Navigate to={receipt.transaction_id !== null ? `/transactions/${receipt.transaction_id}` : '/'} replace />
    )
  }

  // Hand entry is kept for the receipt it opened on, whether the state called
  // for it or the user asked: a read that ends while the user is typing must
  // not swap the form for another view. The write lands on a value that
  // disproves its own guard, so it cannot loop.
  if (view === 'manual' && handEntryFor !== receipt.id) setHandEntryFor(receipt.id)

  return (
    <div ref={rootRef}>
      {/* Announces a change of view once: its text changes with the view. */}
      {view !== null && (
        <span className="sr-only" role="status" aria-live="polite">
          {title}
        </span>
      )}
      {view === 'reading' ? (
        <ReceiptReading receipt={receipt} onFillByHand={() => setHandEntryFor(receipt.id)} />
      ) : view === 'check' ? (
        <ReceiptCheck receipt={receipt} onSaved={() => setSavedHereFor(receipt.id)} />
      ) : view === 'manual' ? (
        <ReceiptManual receipt={receipt} onShowCheck={() => setReleasedFor(receipt.id)} onSaved={() => setSavedHereFor(receipt.id)} />
      ) : null}
    </div>
  )
}
