import { Link } from 'react-router-dom'
import { Receipt } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { iconButtonClass } from '../common/formStyles'
import { useReceiptEntryPoints } from '../../hooks/useReceipts'

// The count badge of the phone Filters trigger, so the two header counts read alike.
// Below 360px its floor steps down so the badge gives back width to the tab row
// beside it instead of holding the line open.
const COUNT_CLASS =
  'min-w-[16px] max-[360px]:min-w-3 h-4 px-1 max-[360px]:px-0.5 rounded-sm bg-primary text-white text-[10px] font-mono inline-flex items-center justify-center'

/** The Activity tab row's trailing button to the receipts queue. The icon shows at every
 *  width, the text label from 640 px, and the ready count whenever it is above zero.
 *  ml-auto holds the row's end: the pages put this beside the tab control in a plain
 *  flex row. The accessible name carries the count at every width, so the label and the
 *  count stay out of it. */
export default function ActivityReceiptsButton() {
  const { t } = useTranslation('nav')
  const { visible, readyCount } = useReceiptEntryPoints()
  if (!visible) return null
  return (
    <Link
      to="/receipts"
      aria-label={readyCount > 0 ? t('receiptsWithCount', { count: readyCount }) : t('receipts')}
      className={`${iconButtonClass} ml-auto gap-1.5 px-2`}
    >
      <Receipt size={14} strokeWidth={1.5} aria-hidden="true" />
      <span className="hidden sm:inline text-xs font-medium" aria-hidden="true">
        {t('receipts')}
      </span>
      {readyCount > 0 && (
        <span className={COUNT_CLASS} aria-hidden="true">
          {readyCount}
        </span>
      )}
    </Link>
  )
}
