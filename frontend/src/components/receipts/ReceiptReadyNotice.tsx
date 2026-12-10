import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { usePermissions } from '../../hooks/usePermissions'
import { receiptDetailKey, useReceiptsList } from '../../hooks/useReceipts'
import { getActivePaneGuard, leaveThroughPaneGuard } from './ReceiptPaneGuardContext'

// The route of a receipt shown on its own page, at every width.
const OPEN_RECEIPT_PATH = /^\/receipts\/(\d+)\/?$/

/** Mounted once, in the layout. Watches the shared receipts list and announces each receipt
 *  once, the first time it is seen ready while the app is open. A list that arrives into an
 *  empty cache is a load: everything ready in it counts as already known and is never
 *  announced. A receipt open on its own page gets no toast either: the user is already
 *  looking at it, and the page switches to the check view under them. A viewer gets no
 *  request. */
export default function ReceiptReadyNotice() {
  const { t } = useTranslation('transactions')
  const { canWrite } = usePermissions()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { pathname } = useLocation()
  const { data } = useReceiptsList(canWrite)
  const knownReadyRef = useRef<Set<number> | null>(null)

  useEffect(() => {
    if (!data) {
      // No list in the cache (first mount, a workspace switch, a sign-out): the next
      // list is a load, not an arrival.
      knownReadyRef.current = null
      return
    }
    const readyIds = data.items.filter((receipt) => receipt.state === 'ready').map((receipt) => receipt.id)
    const known = knownReadyRef.current
    if (known === null) {
      knownReadyRef.current = new Set(readyIds)
      return
    }
    const openMatch = OPEN_RECEIPT_PATH.exec(pathname)
    const openReceiptId = openMatch ? Number(openMatch[1]) : null
    for (const id of readyIds) {
      if (known.has(id)) continue
      known.add(id)
      if (id === openReceiptId) continue
      // One id per receipt, so the Check button can dismiss its own toast.
      const toastId = `receipt-ready-${id}`
      toast.success(
        <span className="flex items-center">
          <span>{t('receipts.notice.ready')}</span>
          {/* Part of the message, not a custom toast component: the library has no
              action option, so the default skin, position and the app Toaster stay. */}
          <button
            type="button"
            onClick={() => {
              toast.dismiss(toastId)
              // The toast can fire while a receipt sits open in the three-pane host,
              // whose guard this layout-mounted notice cannot reach through context;
              // the host publishes it at module scope, and reading it here, at click
              // time, always finds the live one. Beside an open receipt the open
              // replaces the entry, as the host's own selection does; everywhere else
              // it pushes.
              const paneGuard = getActivePaneGuard()
              leaveThroughPaneGuard(paneGuard, () => {
                // The user may already be on this receipt's page while its row still
                // reads `waiting` in the cache: a same-route navigate refetches
                // nothing, so the detail is marked stale first.
                queryClient.invalidateQueries({ queryKey: receiptDetailKey(id) })
                navigate(`/receipts/${id}`, { replace: paneGuard !== null })
              })
            }}
            className="ml-3 shrink-0 rounded-sm text-[13px] font-semibold text-primary hover:text-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus touch-hit"
          >
            {t('receipts.notice.check')}
          </button>
        </span>,
        { id: toastId },
      )
    }
  }, [data, navigate, pathname, t, queryClient])

  return null
}
