import { useState } from 'react'
import type { RefObject } from 'react'
import { AlertTriangle, ChevronDown, Plus } from 'lucide-react'
import { Trans, useTranslation } from 'react-i18next'
import type { SelectOption } from '../common/Select'
import { controlHeightClass } from '../common/formStyles'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { formatAmount } from '../../utils/format'
import { reconcileItems } from '../../utils/receiptMapping'
import { emptyRow } from '../../utils/transactionItems'
import SplitRow, { SplitCategorySelect } from '../transactions/SplitRow'
import type { Row } from '../transactions/TransactionItemsList'

/** The check screen's save controls for the items card. A surface that does
 *  not own the save omits the prop: the remainder offer and "Save the total
 *  only" render only while the controls are passed. */
export interface ReceiptItemsSaveControls {
  /** The category the server's remainder row gets; null leaves it inheriting. */
  remainderCategoryId: number | null
  onRemainderCategoryIdChange: (categoryId: number | null) => void
  /** True while the rows are left out of the save. */
  saveWithoutItems: boolean
  onSaveWithoutItemsChange: (saveWithoutItems: boolean) => void
}

interface Props {
  rows: Row[]
  onChange: (rows: Row[]) => void
  /** Row ids that still carry the low-confidence flag. */
  flaggedRowIds?: ReadonlySet<string>
  /** The row was edited, or the user said it is correct: its flag goes. */
  onRowChecked?: (rowId: string) => void
  /** The transaction's total, as typed: the rows are reconciled against it. */
  total: string
  currencyCode: string | null
  /** The categories of the transaction category's budget: the per-item option list. */
  categoryOptions: SelectOption<number>[]
  /** The transaction's own category id; null hides the per-item selects. */
  transactionCategoryId: number | null
  /** The card's root, for a host that scrolls to it and focuses it. */
  cardRef?: RefObject<HTMLDivElement | null>
  /** The check screen's save controls. A surface that does not own the save omits them. */
  saveControls?: ReceiptItemsSaveControls
}

const NO_ROW_FLAGS: ReadonlySet<string> = new Set()
const CARD_CLASS =
  'bg-surface border border-border rounded-sm p-3 space-y-3 ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'
// The check chip of CheckField: the Near limit chip of design/components.md
// on the warning-tinted row.
const CHECK_CHIP =
  'inline-flex items-center px-2 py-0.5 border rounded-sm font-mono text-[10px] font-medium uppercase tracking-wider select-none shrink-0 ' +
  'bg-surface border-border text-warning-text'
// CheckField renders the chip label and the confirm action; the card reuses
// the same two strings so both surfaces read alike.
const CHIP_LABEL_KEY = 'receipts.check.checkThis'
const ITS_CORRECT_KEY = 'receipts.check.correct'
// Text actions (Add item, It is correct, Save the total only, Include the
// items). touch-hit carries the 44px coarse tap floor; the shared control
// height aligns the actions with the form controls at every pointer.
const textActionClass =
  `${controlHeightClass} inline-flex items-center gap-1 rounded-sm text-xs text-primary hover:text-primary-hover touch-hit ` +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

/** The check screen's line-items card: the split editor's rows, exact
 *  subtotals and a reconciliation line against the transaction's total. The
 *  rows are controlled: the host owns the rows state this card edits. The
 *  footer differs from the split editor's: a receipt's items should add up,
 *  so a shortfall is worth a warning here. */
export default function ReceiptItems({
  rows,
  onChange,
  flaggedRowIds,
  onRowChecked,
  total,
  currencyCode,
  categoryOptions,
  transactionCategoryId,
  cardRef,
  saveControls,
}: Props) {
  const { t } = useTranslation('transactions')
  const isTouch = useIsTouch()
  const [justAddedId, setJustAddedId] = useState<string | null>(null)

  const flags = flaggedRowIds ?? NO_ROW_FLAGS

  const updateRow = (row: Row) => {
    onChange(rows.map((r) => (r.id === row.id ? row : r)))
    // Any edit clears that row's low-confidence flag.
    onRowChecked?.(row.id)
  }

  const removeRow = (rowId: string) => onChange(rows.filter((r) => r.id !== rowId))

  const handleAdd = () => {
    const row = emptyRow()
    onChange([...rows, row])
    setJustAddedId(row.id)
  }

  const categoryNameById = (id: number | null | undefined): string | null => {
    if (id == null) return null
    const label = categoryOptions.find((option) => option.value === id)?.label
    return typeof label === 'string' ? label : null
  }
  const mainCategoryName =
    transactionCategoryId === null ? null : (categoryNameById(transactionCategoryId) ?? t('items.mainCategory'))

  // Exact money only: a named row with no line total in the plain decimal
  // shape leaves the sums out entirely rather than approximating (the server
  // prices such a row as quantity x unit price, for which there is no exact
  // helper). Sign is read off the string: the exact helpers never emit a
  // negative zero.
  const { totals } = reconcileItems(rows, total, transactionCategoryId)
  const difference = totals?.difference ?? null
  const short = difference !== null && !difference.startsWith('-') && difference !== '0.00'
  const currency = currencyCode ?? undefined

  return (
    <div
      ref={cardRef}
      tabIndex={-1}
      role="region"
      aria-label={t('receipts.items.listAria')}
      className={CARD_CLASS}
    >
      <h2 className="text-sm font-medium text-text">{t('receipts.items.title')}</h2>
      {saveControls !== undefined && saveControls.saveWithoutItems ? (
        <>
          <p className="text-xs text-text-muted">{t('receipts.items.withoutItemsNote')}</p>
          <button
            type="button"
            onClick={() => saveControls.onSaveWithoutItemsChange(false)}
            className={textActionClass}
          >
            {t('receipts.items.includeItems')}
          </button>
        </>
      ) : (
        <>
          <ul className="@container divide-y divide-border border-y border-border">
            {rows.map((row) => {
              const flagged = flags.has(row.id)
              return (
                <li key={row.id} className={`py-2 ${flagged ? '-mx-3 bg-warning-bg px-3' : ''}`}>
                  <SplitRow
                    row={row}
                    onChange={updateRow}
                    onRemove={() => removeRow(row.id)}
                    options={categoryOptions}
                    mainCategoryName={mainCategoryName}
                    autoFocus={justAddedId === row.id && !isTouch}
                    footer={
                      flagged && (
                        <div className="mt-1 flex flex-wrap items-center gap-x-3">
                          <span className={CHECK_CHIP}>{t(CHIP_LABEL_KEY)}</span>
                          <button type="button" onClick={() => onRowChecked?.(row.id)} className={textActionClass}>
                            {t(ITS_CORRECT_KEY)}
                          </button>
                        </div>
                      )
                    }
                  />
                </li>
              )
            })}
          </ul>

          <button type="button" onClick={handleAdd} className={textActionClass}>
            <Plus size={14} strokeWidth={1.5} /> {t('receipts.items.addItem')}
          </button>
          {mainCategoryName === null && <p className="text-xs text-text-muted">{t('items.needsCategory')}</p>}

          {totals !== null && (
            <>
              <div role="group" aria-label={t('receipts.items.subtotalsAria')} className="space-y-1">
                {totals.subtotals.map((subtotal) => {
                  // A null categoryId is the inherit share: its name is the
                  // transaction category's, not "no category".
                  const name = categoryNameById(subtotal.categoryId ?? transactionCategoryId) ?? t('form.uncategorized')
                  return (
                    <div
                      key={subtotal.categoryId ?? 'none'}
                      className={`${controlHeightClass} flex items-center justify-between gap-3`}
                    >
                      <span className="min-w-0 truncate text-xs text-text-muted">{name}</span>
                      <span className="font-mono text-xs whitespace-nowrap text-text">
                        {formatAmount(subtotal.amount, currency)}
                      </span>
                    </div>
                  )
                })}
              </div>
              {difference === '0.00' ? (
                <p className="text-xs text-text-muted">{t('receipts.items.addedUp')}</p>
              ) : (
                <p className="text-xs text-warning-text inline-flex items-center gap-1">
                  <AlertTriangle size={14} strokeWidth={1.5} />
                  {/* The amount rides a mono span: Geist never renders a currency amount. */}
                  {difference !== null && difference.startsWith('-') ? (
                    <Trans
                      i18nKey="receipts.items.over"
                      t={t}
                      values={{ amount: formatAmount(difference.slice(1), currency) }}
                      components={{ amount: <span className="font-mono tabular-nums" /> }}
                    />
                  ) : (
                    <Trans
                      i18nKey="receipts.items.short"
                      t={t}
                      values={{ amount: formatAmount(difference ?? '', currency) }}
                      components={{ amount: <span className="font-mono tabular-nums" /> }}
                    />
                  )}
                </p>
              )}
            </>
          )}

          {saveControls !== undefined && short && difference !== null && (
            <div
              role="group"
              aria-label={t('items.restLabel')}
              className="bg-background border border-border rounded-sm p-3 space-y-2"
            >
              {/* The system owns the remainder's existence and size; only its
                  category is user-editable here - the check screen never
                  sends a remainder name. */}
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm text-text">{t('items.restLabel')}</span>
                <span className="font-mono text-xs text-text-muted whitespace-nowrap">
                  {formatAmount(difference, currency)}
                </span>
              </div>
              <p className="text-[11px] text-text-muted">{t('receipts.items.remainderOffer')}</p>
              {mainCategoryName !== null && (
                <SplitCategorySelect
                  value={saveControls.remainderCategoryId}
                  onChange={saveControls.onRemainderCategoryIdChange}
                  options={categoryOptions}
                  mainCategoryName={mainCategoryName}
                />
              )}
            </div>
          )}

          {saveControls !== undefined && rows.length > 0 && (
            <button
              type="button"
              onClick={() => saveControls.onSaveWithoutItemsChange(true)}
              className={textActionClass}
            >
              {t('receipts.items.saveTotalOnly')}
            </button>
          )}
        </>
      )}
    </div>
  )
}

/** What the whole-transaction Category field becomes while the items carry
 *  more than one category: a button that leads to them (its visible text is
 *  its accessible name), never a disabled Select. */
export function ItemsCategoryButton({ count, onClick }: { count: number; onClick: () => void }) {
  const { t } = useTranslation('transactions')
  return (
    <button
      type="button"
      onClick={onClick}
      className={`${controlHeightClass} inline-flex max-w-full items-center gap-1 rounded-sm text-left text-xs text-primary hover:text-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus`}
    >
      <span className="truncate">{t('receipts.items.fromItems', { count })}</span>
      <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
    </button>
  )
}
