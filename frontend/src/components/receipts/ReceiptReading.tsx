import { useNavigate } from 'react-router-dom'
import { Check } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { ReceiptDetail } from '../../types'
import PageHeader from '../layout/PageHeader'
import { primaryButtonClass } from '../common/formStyles'
import ReceiptImage from './ReceiptImage'
import ScanReceiptButton from './ScanReceiptButton'

interface Props {
  receipt: ReceiptDetail
  /** The user chose to fill this receipt in by hand instead of waiting. */
  onFillByHand: () => void
}

export default function ReceiptReading({ receipt, onFillByHand }: Props) {
  const { t } = useTranslation('transactions')
  const navigate = useNavigate()

  return (
    <>
      <PageHeader
        title={t('receipts.photoSaved')}
        backTo="/receipts"
        actions={
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => navigate('/receipts')} className={primaryButtonClass}>
              {t('receipts.done')}
            </button>
            <ScanReceiptButton label="scanAnother" />
            <button
              type="button"
              onClick={onFillByHand}
              className="text-xs text-text-muted hover:text-text transition-colors touch-hit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus rounded-sm"
            >
              {t('receipts.fillByHandNow')}
            </button>
          </div>
        }
      />
      <div className="space-y-6">
        <ReceiptImage receiptId={receipt.id} mode="strip" />
        {/* No live region around the steps: the page announces a change of view once. */}
        <ol className="space-y-3">
          <li className="flex items-center gap-2 text-sm text-text">
            <span className="w-3.5 shrink-0 flex items-center justify-center">
              <Check size={14} strokeWidth={1.5} className="text-positive" aria-hidden="true" />
            </span>
            <span>{t('receipts.stepSaved')}</span>
          </li>
          {/* The active step carries a pulsing bar, not a spinner. */}
          <li className="text-sm font-medium text-text" aria-current="step">
            <div className="flex items-center gap-2">
              <span className="w-3.5 shrink-0" aria-hidden="true" />
              <span>{t('receipts.stepReading')}</span>
            </div>
            <div className="mt-2 h-1 bg-primary animate-pulse rounded-none" aria-hidden="true" />
          </li>
          <li className="flex items-center gap-2 text-sm text-text-muted">
            <span className="w-3.5 shrink-0" aria-hidden="true" />
            <span>{t('receipts.stepReady')}</span>
          </li>
        </ol>
        <p className="text-sm text-text-muted">{t('receipts.noNeedToWait')}</p>
      </div>
    </>
  )
}
