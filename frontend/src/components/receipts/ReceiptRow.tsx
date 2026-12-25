import { Link } from 'react-router-dom'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { format, parseISO } from 'date-fns'
import type { Locale } from 'date-fns/locale'
import { User } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useLanguage } from '../../i18n/LanguageContext'
import { getDateLocale } from '../../i18n/dateLocales'
import type { Receipt } from '../../types'
import { formatAmount, getLanguage, getNumberStyle } from '../../utils/format'
import { countValuesToCheck } from '../../utils/receiptMapping'
import { useCheckedRowCount } from '../../hooks/useReceiptCheckedRows'

// Every row reserves the 2px left border, transparent when unselected, so selection
// never shifts the content. The two class sets swap whole, as the transaction table's
// rows do: the selected branch carries its background alone.
const ROW_BASE =
  'flex flex-col justify-center gap-0.5 px-3 py-1.5 min-h-8 pointer-coarse:min-h-[52px] border-l-2 transition-colors ' +
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus'
const ROW_UNSELECTED = `${ROW_BASE} border-l-transparent hover:bg-surface-hover`
const ROW_SELECTED = `${ROW_BASE} border-l-primary bg-surface-hover`

const TAG_CLASS =
  'shrink-0 inline-flex items-center px-2 py-0.5 border rounded-sm font-mono text-[10px] font-medium uppercase tracking-wider select-none ' +
  'bg-warning-bg border-warning/20 text-text'

interface ReceiptRowProps {
  receipt: Receipt
  /** True for the receipt the route shows: a left rule and a tinted background. */
  selected?: boolean
  /** Opens the receipt through the host instead of the link's own navigation: the queue at
   *  1024 and up, where every selection replaces the entry and passes the host's leave
   *  guard. A click with a modifier key keeps the browser's own behaviour. */
  onOpen?: (receipt: Receipt) => void
  /** The row is an item of a menu (the collapsed queue): the link is the menu item and
   *  needs no list item around it. */
  menuitem?: boolean
}

// The date part reuses formatFullDate's per-language order - month-first in
// English only, day-first in every other language, digits-and-dots for the eu
// number style - with the time appended, because a queue fills up within a day.
function formatCapturedAt(iso: string, locale: Locale): string {
  const pattern = getNumberStyle() === 'eu'
    ? 'dd.MM.yyyy HH:mm'
    : (getLanguage() === 'en' ? 'MMM d y, HH:mm' : 'd MMM y, HH:mm')
  return format(parseISO(iso), pattern, { locale })
}

/** One row of the receipts list: a link to the receipt's page. Two lines: what to do
 *  with the receipt and its total, then what is known about it - the merchant, the
 *  capture time and who uploaded it. */
export default function ReceiptRow({ receipt, selected = false, onOpen, menuitem = false }: ReceiptRowProps) {
  const { t } = useTranslation('transactions')
  const { language } = useLanguage()
  const locale = getDateLocale(language)
  const { result } = receipt
  // Rows the check screen retired lower the count here too: the queue and the
  // check screen read the same store, so the two numbers agree while a receipt
  // is being checked. The floor keeps a receipt left unsaved from reading a
  // negative count on its way out.
  const checkedRowCount = useCheckedRowCount(receipt.id)

  // A plain click on a queue row goes through the host. A click with a modifier key is the
  // browser's own (a new tab, a new window) and is left alone.
  const openThroughHost = (e: ReactMouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
    e.preventDefault()
    onOpen?.(receipt)
  }

  let headline: string
  if (receipt.state === 'ready' || receipt.state === 'saved') {
    const toCheck = Math.max(0, countValuesToCheck(result) - checkedRowCount)
    headline = toCheck > 0 ? t('receipts.row.toCheck', { count: toCheck }) : t('receipts.row.ready')
  } else if (receipt.state === 'waiting') {
    headline = t('receipts.row.waiting')
  } else if (receipt.state === 'failed') {
    headline = t('receipts.row.failed')
  } else {
    headline = t('receipts.row.reading')
  }
  const merchant = result?.merchant ?? null
  const total = result && result.total !== null ? formatAmount(result.total, result.currency ?? undefined) : null

  const Item = menuitem ? 'div' : 'li'
  return (
    <Item>
      <Link
        to={`/receipts/${receipt.id}`}
        role={menuitem ? 'menuitem' : undefined}
        aria-current={selected ? 'true' : undefined}
        onClick={onOpen ? openThroughHost : undefined}
        className={selected ? ROW_SELECTED : ROW_UNSELECTED}
      >
        <span className="flex items-center justify-between gap-3 min-w-0">
          {/* The count leads the headline in every locale, and the floor keeps it past
              any squeeze: the words yield to the amount, the number never does. */}
          <span className="min-w-16 truncate text-sm text-text">{headline}</span>
          {total !== null && (
            <span className="shrink-0 font-mono text-sm text-text whitespace-nowrap">{total}</span>
          )}
        </span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-text-muted min-w-0">
          <span className={`min-w-0 truncate ${merchant !== null ? 'text-text' : ''}`}>
            {merchant ?? t('receipts.row.unread')}
          </span>
          {receipt.possible_duplicate && <span className={TAG_CLASS}>{t('receipts.row.duplicate')}</span>}
          <time dateTime={receipt.created_at} className="shrink-0 font-mono">
            {formatCapturedAt(receipt.created_at, locale)}
          </time>
          {receipt.uploader_name && (
            <span className="min-w-0 truncate inline-flex items-center gap-1">
              <User size={14} strokeWidth={1.5} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate">{receipt.uploader_name}</span>
            </span>
          )}
        </span>
      </Link>
    </Item>
  )
}
