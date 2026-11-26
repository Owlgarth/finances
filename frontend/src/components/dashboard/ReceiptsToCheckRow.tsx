import { Link } from 'react-router-dom'
import { ChevronRight, Receipt } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useReceiptEntryPoints } from '../../hooks/useReceipts'
import { controlHeightClass } from '../common/formStyles'

/** One Home row, in the getting-started card's register, whenever a receipt waits to be
 *  checked. It shares its count with the Activity header and the add button's dot. */
export default function ReceiptsToCheckRow() {
  const { t } = useTranslation('dashboard')
  const { visible, readyCount } = useReceiptEntryPoints()
  if (!visible || readyCount === 0) return null
  return (
    <div className="bg-surface border border-border rounded-sm p-4 mb-4">
      <ul>
        <li>
          <Link
            to="/receipts"
            className={`flex items-center gap-2 px-1.5 -mx-1.5 rounded-sm hover:bg-surface-hover transition-colors ${controlHeightClass}`}
          >
            <span className="w-3.5 shrink-0 flex items-center justify-center" aria-hidden="true">
              <Receipt size={14} strokeWidth={1.5} className="text-warning" />
            </span>
            <span className="min-w-0 flex-1 truncate text-sm text-text">
              {t('receipts.toCheck', { count: readyCount })}
            </span>
            <ChevronRight size={14} strokeWidth={1.5} className="text-text-muted shrink-0" aria-hidden="true" />
          </Link>
        </li>
      </ul>
    </div>
  )
}
