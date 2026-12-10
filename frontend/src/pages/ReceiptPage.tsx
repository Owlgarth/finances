import { useLayoutEffect, useRef } from 'react'
import { Navigate, useParams } from 'react-router-dom'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'

import { useWorkspace } from '../contexts/WorkspaceContext'
import { usePermissions } from '../hooks/usePermissions'
import { useReceipt } from '../hooks/useReceipts'
import PageHeader from '../components/layout/PageHeader'
import ReceiptFormHost from '../components/receipts/ReceiptFormHost'
import { secondaryButtonClass } from '../components/common/formStyles'

export default function ReceiptPage() {
  const { t } = useTranslation('transactions')
  const { id: idParam } = useParams<{ id: string }>()
  const { workspace, isLoading: workspaceLoading } = useWorkspace()
  const { canWrite } = usePermissions()
  const receiptId = Number(idParam)
  const validId = Number.isInteger(receiptId) && receiptId > 0
  const receiptQuery = useReceipt(validId ? receiptId : null)
  const receipt = receiptQuery.data
  // The receipt whose form is on screen: null while it loads, is unknown, or is saved.
  const formId = receipt !== undefined && receipt.state !== 'saved' ? receipt.id : null

  const rootRef = useRef<HTMLDivElement>(null)
  const formHostRef = useRef<HTMLDivElement>(null)
  const statusRef = useRef<HTMLSpanElement>(null)
  // Both are written in the layout effect only.
  const focusBeforeSwapRef = useRef<Element | null>(null)
  const shownIdRef = useRef<number | null>(null)

  // Focus across a change of receipt, as the three-pane host does: "Save and
  // check next" swaps the keyed form host, and the new form would otherwise
  // come up with focus left on the body and no word about the change. The
  // first receipt of this mount is the page arriving, not a change: it moves
  // nothing. DOM only.
  useLayoutEffect(() => {
    const before = focusBeforeSwapRef.current
    focusBeforeSwapRef.current = null
    if (formId !== null) {
      const shown = shownIdRef.current
      shownIdRef.current = formId
      // Another receipt starts at the top of the page.
      const main = rootRef.current?.closest('main')
      if (main) main.scrollTop = 0
      const host = formHostRef.current
      if (before instanceof HTMLElement && before !== document.body && before.isConnected && host !== null && !host.contains(before)) {
        // Focus was outside the form and still connected: it stays there.
        before.focus({ preventScroll: true })
      } else if (shown !== null && shown !== formId) {
        // The receipt the user was in went away with its form: its heading
        // takes the focus back, and the change is said once.
        const heading = host?.querySelector<HTMLElement>('h1')
        if (heading) {
          heading.tabIndex = -1
          heading.focus({ preventScroll: true })
        }
        if (statusRef.current) statusRef.current.textContent = t('receipts.queue.nextReceipt')
      }
    }
    // Cleanup runs when the commit that swaps the keyed form host starts, while
    // the old form is still in the DOM and focus has not moved: that is the
    // only moment where focus was before the swap can be answered. It also
    // covers a form that arrives from the loading hold.
    return () => {
      focusBeforeSwapRef.current = document.activeElement
    }
  }, [formId, t])

  // Viewers (and workspace-less mounts) get no receipts: every receipts
  // endpoint answers them with a 403. Held through the workspace-loading
  // window so a legitimate member is not bounced by an unresolved role.
  if (!workspaceLoading && (!workspace || !canWrite)) {
    return <Navigate to="/" replace />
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

  return (
    <div ref={rootRef} className="p-6 max-sm:p-0 max-w-5xl mx-auto">
      {receipt === undefined ? (
        <>
          <PageHeader title={t('receipts.title')} backTo="/receipts" />
          <div className="space-y-3 pt-2" aria-hidden="true">
            <div className="h-8 bg-surface-muted rounded-sm animate-pulse" />
            <div className="h-40 bg-surface-muted rounded-sm animate-pulse" />
          </div>
        </>
      ) : (
        <div ref={formHostRef}>
          <ReceiptFormHost key={receipt.id} receipt={receipt} />
        </div>
      )}
      <span ref={statusRef} role="status" className="sr-only" />
    </div>
  )
}
