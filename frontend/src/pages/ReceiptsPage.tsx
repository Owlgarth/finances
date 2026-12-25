import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { CloudOff, Receipt as ReceiptIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Receipt, ReceiptState } from '../types'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { useReceiptDeferredDelete } from '../hooks/useDeferredDelete'
import { useExtractionConfig } from '../hooks/useDomain'
import { usePermissions } from '../hooks/usePermissions'
import { useReceipt, useReceiptsList } from '../hooks/useReceipts'
import { useBreakpoint } from '../hooks/useBreakpoint'
import PageHeader from '../components/layout/PageHeader'
import ScanReceiptButton from '../components/receipts/ScanReceiptButton'
import DropUploadZone from '../components/receipts/DropUploadZone'
import ReceiptRow from '../components/receipts/ReceiptRow'
import ReceiptImage from '../components/receipts/ReceiptImage'
import ReceiptFormHost from '../components/receipts/ReceiptFormHost'
import {
  ReceiptPaneGuardContext,
  setActivePaneGuard,
  type ReceiptPaneGuard,
} from '../components/receipts/ReceiptPaneGuardContext'
import ReceiptQueueColumn, { ReceiptQueueMenu, type ReceiptGroup } from '../components/receipts/ReceiptQueueColumn'
import ConfirmDialog from '../components/common/ConfirmDialog'
import EmptyState from '../components/common/EmptyState'
import { SkeletonRows } from '../components/common/Skeleton'
import { secondaryButtonClass } from '../components/common/formStyles'
import { formatAmount } from '../utils/format'

// Faster than this, a blank beat reads better than a flash of placeholder shapes.
const SKELETON_DELAY_MS = 300

const GROUP_LABEL_KEYS = [
  'receipts.list.groupReady',
  'receipts.list.groupProgress',
  'receipts.list.groupHelp',
] as const

type GroupLabelKey = (typeof GROUP_LABEL_KEYS)[number]

// Which group shows a receipt, by state. A saved receipt never appears in the open list.
const GROUP_OF_STATE: Record<ReceiptState, GroupLabelKey> = {
  ready: 'receipts.list.groupReady',
  queued: 'receipts.list.groupProgress',
  reading: 'receipts.list.groupProgress',
  waiting: 'receipts.list.groupHelp',
  failed: 'receipts.list.groupHelp',
  saved: 'receipts.list.groupReady',
}

const CHIP_BASE =
  'shrink-0 inline-flex items-center gap-1 px-2 py-0.5 border rounded-sm font-mono text-[10px] font-medium uppercase tracking-wider select-none'

const EMPTY_ICON = <ReceiptIcon size={48} strokeWidth={1.5} className="text-text-muted/30" />

interface ScannerChipProps {
  /** False until the config query has its first response. Nothing renders then: "no
   *  parser configured" and "not known yet" are different facts. */
  loaded: boolean
  enabled: boolean
  reachable: boolean
}

function ScannerChip({ loaded, enabled, reachable }: ScannerChipProps) {
  const { t } = useTranslation('transactions')
  if (!loaded) return null
  if (!enabled) {
    return <span className={`${CHIP_BASE} bg-surface border-border text-text`}>{t('receipts.scanner.notConfigured')}</span>
  }
  if (reachable) {
    return <span className={`${CHIP_BASE} bg-surface border-border text-text`}>{t('receipts.scanner.online')}</span>
  }
  return (
    <span className={`${CHIP_BASE} bg-warning-bg border-warning/20 text-text`}>
      <CloudOff size={14} strokeWidth={1.5} aria-hidden="true" />
      {t('receipts.scanScannerOff')}
    </span>
  )
}

export default function ReceiptsPage() {
  const { t } = useTranslation('transactions')
  const { workspace, isLoading: workspaceLoading } = useWorkspace()
  const { canWrite } = usePermissions()
  const list = useReceiptsList(canWrite)
  // A receipt inside its delete's Undo window leaves the groups at once. The empty
  // state keeps reading `items`: deleting the only receipt must not show it for the
  // window, and Undo brings the row back from cache with no request.
  const { pendingId } = useReceiptDeferredDelete()
  const navigate = useNavigate()
  const { isDesktop } = useBreakpoint()
  // At 1024 and up this page also hosts one receipt: the /receipts/:id route renders it
  // here, so it reads :id itself, as the transactions page does.
  const params = useParams()
  const routeId = params.id && /^\d+$/.test(params.id) ? Number(params.id) : null
  // A receipt route whose id carries something the page cannot read (`/receipts/abc`)
  // or a non-positive number (`/receipts/0`, and `/receipts/00` since `Number("00")`
  // is 0) is not an open receipt: the record's not-found at every width, the same
  // view the phone page shows, and never a pane query for an id that cannot exist.
  const invalidId = params.id !== undefined && (routeId === null || routeId <= 0)
  // A receipt whose delete is armed is not open: no list shows it any more.
  const threePane = isDesktop && routeId !== null && routeId !== pendingId

  // The leave guard of the three panes. The form in the pane reports its unsaved-edits
  // state here, and every way out of it (a row of the queue, the form's own back action,
  // Escape, a scan from the header, the ready notice's Check) goes through the one
  // confirm.
  const paneDirtyRef = useRef(false)
  const [pendingLeave, setPendingLeave] = useState<{ target: () => void } | null>(null)
  const [paneGuard] = useState<ReceiptPaneGuard>(() => ({
    requestLeave: (target) => {
      if (paneDirtyRef.current) setPendingLeave({ target })
      else target()
    },
    setDirty: (dirty) => {
      paneDirtyRef.current = dirty
    },
  }))

  // The layout's ready notice reaches this guard through the module bridge: the notice
  // sits outside this tree, and its Check action must ask before it swaps the open
  // receipt while the form holds unsaved edits.
  useEffect(() => {
    if (!threePane) return
    setActivePaneGuard(paneGuard)
    return () => setActivePaneGuard(null)
  }, [threePane, paneGuard])
  const { enabled: extractionEnabled, reachable: extractionReachable, loaded: extractionLoaded } = useExtractionConfig()
  const isPending = list.isPending

  // The skeleton waits out the delay on every load. A finished load disarms it during
  // render, because a workspace switch reloads this list inside the same mount.
  const [slow, setSlow] = useState(false)
  if (!isPending && slow) setSlow(false)
  useEffect(() => {
    if (!isPending) return
    const timer = window.setTimeout(() => setSlow(true), SKELETON_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [isPending])

  // Viewers (and, defense-in-depth, workspace-less mounts) never see a receipts
  // surface. Held through the workspace-loading window so a legitimate member is
  // not bounced by an unresolved role. The list query is gated on canWrite too,
  // so a viewer fires no receipts request even in the tick before this redirect.
  if (!workspaceLoading && (!workspace || !canWrite)) {
    return <Navigate to="/" replace />
  }

  // An id the page cannot read is not an open receipt: the record's not-found, the same
  // view the full page below 1024 shows for it.
  if (invalidId) {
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

  const items = list.data?.items ?? []
  const visibleItems = pendingId === null ? items : items.filter((receipt) => receipt.id !== pendingId)

  const groups: ReceiptGroup[] = GROUP_LABEL_KEYS
    .map((labelKey) => ({
      labelKey,
      items: visibleItems.filter((receipt) => GROUP_OF_STATE[receipt.state] === labelKey),
    }))
    .filter((group) => group.items.length > 0)

  // The one node both shapes show while there is no group to list.
  const placeholder = list.data ? (
    items.length === 0 ? (
      <EmptyState icon={EMPTY_ICON} message={t('receipts.list.empty')} />
    ) : null
  ) : list.isError ? (
    <EmptyState
      icon={EMPTY_ICON}
      message={t('receipts.list.loadFailed')}
      action={{ label: t('receipts.list.retry'), onClick: () => void list.refetch() }}
    />
  ) : slow ? (
    <SkeletonRows count={5} rowClassName="h-10 w-full" />
  ) : null

  // Opens a receipt from this page. With a receipt open (the three panes) the selection
  // replaces the entry, so Back returns to the list and never walks the receipts, and it
  // asks first while that receipt's form holds unsaved edits; on the bare list the first
  // open pushes.
  const selectReceipt = (receipt: Receipt) => {
    const target = () => navigate(`/receipts/${receipt.id}`, { replace: threePane })
    paneGuard.requestLeave(target)
  }

  // A dropped batch opens its first stored receipt through the same guarded
  // selection a queue row uses; when every file failed there is nothing to open.
  const handleDropped = (receipts: Receipt[]) => {
    if (receipts[0]) selectReceipt(receipts[0])
  }

  return (
    <DropUploadZone onUploaded={handleDropped}>
      {/* Around the whole page, the header included: the scan button lives there, and
          its open of what was stored is one of the exits the guard must ask about.
          Only a form in the panes can report unsaved edits, so on the bare list the
          guard answers every exit at once. */}
      <ReceiptPaneGuardContext.Provider value={paneGuard}>
        <div className={threePane ? 'p-6 max-sm:p-0' : 'p-6 max-sm:p-0 max-w-5xl mx-auto'}>
          <PageHeader title={t('receipts.list.title')} actions={<ScanReceiptButton />} showAccountActions />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-4">
            <ScannerChip loaded={extractionLoaded} enabled={extractionEnabled} reachable={extractionReachable} />
            <p className="text-xs text-text-muted">{t('receipts.list.retention')}</p>
          </div>
          {threePane && routeId !== null ? (
            <>
              <ReceiptQueueMenu groups={groups} placeholder={placeholder} selectedId={routeId} onOpen={selectReceipt} />
              <div className="flex gap-6">
                <ReceiptQueueColumn groups={groups} placeholder={placeholder} selectedId={routeId} onOpen={selectReceipt} />
                <ReceiptPanes receiptId={routeId} />
              </div>
              <ConfirmDialog
                isOpen={pendingLeave !== null}
                title={t('unsavedChanges.title')}
                message={t('unsavedChanges.message')}
                confirmLabel={t('unsavedChanges.discard')}
                destructive
                onConfirm={() => {
                  const target = pendingLeave?.target ?? null
                  setPendingLeave(null)
                  target?.()
                }}
                onCancel={() => setPendingLeave(null)}
              />
            </>
          ) : list.data && items.length > 0 ? (
            groups.map((group) => (
              <section key={group.labelKey} className="mb-4">
                <h2 className="font-mono text-[10px] font-medium uppercase tracking-wider text-text-muted mb-1">
                  {t(group.labelKey, { count: group.items.length })}
                </h2>
                <ul className="border border-border rounded-sm overflow-hidden divide-y divide-border">
                  {group.items.map((receipt) => (
                    <ReceiptRow key={receipt.id} receipt={receipt} />
                  ))}
                </ul>
              </section>
            ))
          ) : (
            placeholder
          )}
        </div>
      </ReceiptPaneGuardContext.Provider>
    </DropUploadZone>
  )
}

/** The two panes beside the queue for the open receipt: its photo, and the form host that
 *  shows the view for its state. */
function ReceiptPanes({ receiptId }: { receiptId: number }) {
  const { t } = useTranslation('transactions')
  // Polls by itself while any receipt is being read and refetches on window focus.
  const detail = useReceipt(receiptId)
  const receipt = detail.data
  const result = receipt?.result ?? null

  const paneRef = useRef<HTMLDivElement>(null)
  const formHostRef = useRef<HTMLDivElement>(null)
  const statusRef = useRef<HTMLSpanElement>(null)
  // Both are written in the layout effect only.
  const focusBeforeSwapRef = useRef<Element | null>(null)
  const shownIdRef = useRef<number | null>(null)
  // The receipt whose form is on screen: null while it loads, is unknown, or is saved.
  const formId = receipt !== undefined && receipt.state !== 'saved' ? receipt.id : null

  // The photo's text alternative: each value the scanner read beside the label of its field.
  const readValues =
    result === null
      ? []
      : [
          result.merchant === null ? null : { label: t('form.descriptionLabel'), value: result.merchant },
          result.date === null ? null : { label: t('form.dateLabel'), value: result.date },
          result.total === null
            ? null
            : { label: t('form.amountLabel'), value: formatAmount(result.total, result.currency ?? undefined) },
        ].filter((entry): entry is { label: string; value: string } => entry !== null)

  // Focus across a change of receipt. The form host is keyed, so another receipt mounts a
  // new one, and the new form's own autofocus would otherwise take focus from wherever
  // it was.
  useLayoutEffect(() => {
    const before = focusBeforeSwapRef.current
    focusBeforeSwapRef.current = null
    if (formId !== null) {
      const shown = shownIdRef.current
      shownIdRef.current = formId
      // Another receipt starts at the top of the page.
      const main = paneRef.current?.closest('main')
      if (main) main.scrollTop = 0
      const host = formHostRef.current
      if (before instanceof HTMLElement && before !== document.body && before.isConnected && host !== null && !host.contains(before)) {
        // Focus was outside the old form (a queue row): it stays there.
        before.focus({ preventScroll: true })
      } else if (shown !== null && shown !== formId) {
        // The first receipt of this mount is the page arriving, not a change: it moves
        // nothing. Otherwise the receipt the user was in went away with its form: its
        // heading takes the focus back, and the change is said once.
        const heading = host?.querySelector<HTMLElement>('h1')
        if (heading) {
          heading.tabIndex = -1
          heading.focus({ preventScroll: true })
        }
        if (statusRef.current) statusRef.current.textContent = t('receipts.queue.nextReceipt')
      }
    }
    // Cleanup runs when the commit that swaps the keyed form host starts, while the old
    // form is still in the DOM and focus has not moved: that is the only moment where
    // focus was before the swap can be answered. It also covers a form that arrives from
    // the loading hold.
    return () => {
      focusBeforeSwapRef.current = document.activeElement
    }
  }, [formId, t])

  return (
    <>
      {/* In flow, sticky beside the scrolling form, and exactly as tall as the scrollport
          leaves once it sticks. The viewer fills the height it is given. */}
      <div className="flex-1 min-w-0 sticky top-6 self-start h-[calc(100vh-3rem)]">
        {receipt ? (
          <ReceiptImage receiptId={receipt.id} mode="pane" readValues={readValues} />
        ) : (
          <div className="h-full bg-surface-muted rounded-sm animate-pulse" aria-hidden="true" />
        )}
      </div>
      <div ref={paneRef} className="w-[360px] shrink-0">
        {receipt !== undefined ? (
          <div ref={formHostRef}>
            {/* Keyed per receipt: a new receipt gets a new form host, with none of the
                state of the last one. A saved receipt's host leaves for its transaction,
                or renders nothing when this visit saved it. */}
            <ReceiptFormHost key={receipt.id} receipt={receipt} />
          </div>
        ) : detail.isError ? (
          <p className="text-sm text-text-muted pt-2">{t('receipts.notFound')}</p>
        ) : (
          <div className="space-y-3 pt-2" aria-hidden="true">
            <div className="h-8 bg-surface-muted rounded-sm animate-pulse" />
            <div className="h-40 bg-surface-muted rounded-sm animate-pulse" />
          </div>
        )}
        <span ref={statusRef} role="status" className="sr-only" />
      </div>
    </>
  )
}
