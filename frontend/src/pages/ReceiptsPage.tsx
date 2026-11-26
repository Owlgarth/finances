import { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { CloudOff, Receipt as ReceiptIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ReceiptState } from '../types'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { useReceiptDeferredDelete } from '../hooks/useDeferredDelete'
import { useExtractionConfig } from '../hooks/useDomain'
import { usePermissions } from '../hooks/usePermissions'
import { useReceiptsList } from '../hooks/useReceipts'
import PageHeader from '../components/layout/PageHeader'
import ScanReceiptButton from '../components/receipts/ScanReceiptButton'
import ReceiptRow from '../components/receipts/ReceiptRow'
import EmptyState from '../components/common/EmptyState'
import { SkeletonRows } from '../components/common/Skeleton'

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

  const items = list.data?.items ?? []
  const visibleItems = pendingId === null ? items : items.filter((receipt) => receipt.id !== pendingId)

  return (
    <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
      <PageHeader title={t('receipts.list.title')} actions={<ScanReceiptButton />} showAccountActions />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-4">
        <ScannerChip loaded={extractionLoaded} enabled={extractionEnabled} reachable={extractionReachable} />
        <p className="text-xs text-text-muted">{t('receipts.list.retention')}</p>
      </div>
      {list.data ? (
        items.length === 0 ? (
          <EmptyState icon={EMPTY_ICON} message={t('receipts.list.empty')} />
        ) : (
          GROUP_LABEL_KEYS.map((labelKey) => {
            const groupItems = visibleItems.filter((receipt) => GROUP_OF_STATE[receipt.state] === labelKey)
            if (groupItems.length === 0) return null
            return (
              <section key={labelKey} className="mb-4">
                <h2 className="font-mono text-[10px] font-medium uppercase tracking-wider text-text-muted mb-1">
                  {t(labelKey, { count: groupItems.length })}
                </h2>
                <ul className="border border-border rounded-sm overflow-hidden divide-y divide-border">
                  {groupItems.map((receipt) => (
                    <ReceiptRow key={receipt.id} receipt={receipt} />
                  ))}
                </ul>
              </section>
            )
          })
        )
      ) : list.isError ? (
        <EmptyState
          icon={EMPTY_ICON}
          message={t('receipts.list.loadFailed')}
          action={{ label: t('receipts.list.retry'), onClick: () => void list.refetch() }}
        />
      ) : slow ? (
        <SkeletonRows count={5} rowClassName="h-10 w-full" />
      ) : null}
    </div>
  )
}
