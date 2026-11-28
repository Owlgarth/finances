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
    <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
      {receipt === undefined ? (
        <>
          <PageHeader title={t('receipts.title')} backTo="/receipts" />
          <div className="space-y-3 pt-2" aria-hidden="true">
            <div className="h-8 bg-surface-muted rounded-sm animate-pulse" />
            <div className="h-40 bg-surface-muted rounded-sm animate-pulse" />
          </div>
        </>
      ) : (
        <ReceiptFormHost key={receipt.id} receipt={receipt} />
      )}
    </div>
  )
}
