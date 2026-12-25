import { useId, useState } from 'react'
import type { KeyboardEvent, RefObject } from 'react'
import { AlertTriangle, ChevronDown, Plus, Trash2 } from 'lucide-react'
import { Trans, useTranslation } from 'react-i18next'
import Select, { type SelectOption } from '../common/Select'
import { controlHeightClass, inputClass, labelClass } from '../common/formStyles'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { formatAmount } from '../../utils/format'
import { reconcileItems } from '../../utils/receiptMapping'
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
  /** The transaction's own category id; null disables the per-item selects. */
  transactionCategoryId: number | null
  /** The card's root, for a host that scrolls to it and focuses it. */
  cardRef?: RefObject<HTMLDivElement | null>
  /** The check screen's save controls. A surface that does not own the save omits them. */
  saveControls?: ReceiptItemsSaveControls
}

const NO_ROW_FLAGS: ReadonlySet<string> = new Set()
// The lists' empty-value glyph, in escape form: never a raw byte in source.
const NO_AMOUNT = '\u2014'
const CARD_CLASS =
  'bg-surface border border-border rounded-sm p-3 space-y-3 ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'
// The warning tint fills a flagged row in place of the surface. Keep the
// `border` width keyword and swap ONLY the color: preflight resets the border
// width to 0 without it.
const cardShell = (isOpen: boolean, flagged: boolean): string =>
  (flagged ? 'bg-warning-bg' : 'bg-surface') + ' border rounded-sm p-3 ' + (isOpen ? 'border-primary ring-1 ring-primary' : 'border-border')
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

// Byte-equivalent copies of TransactionItemsList's row anatomy (two
// consumers; extract at the third). This card does not mount that list: it
// sums its footer in floats and has no per-row flag, while the money here
// must be exact and every row can carry the low-confidence chip.
const emptyRow = (): Row => ({ id: crypto.randomUUID(), name: '', quantity: '1', unit_price: '', line_total: '', categoryId: null })

/** Sentinel Select value for "inherit the transaction category" - the shared
 *  Select cannot hold a null-valued option, and 0 can never collide with a
 *  real category id. */
const INHERIT_CATEGORY = 0

// Action icon buttons: real 44x44 boxes on coarse pointers (NOT .touch-hit - adjacent
// expanded hit areas of neighboring buttons would overlap). Keyed on the pointer, not
// viewport width, so a touch tablet above `sm` keeps full-size targets.
const actionBtn =
  'inline-flex items-center justify-center p-1.5 text-text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px]'

/** DOM ids wiring one item row's expandable region and inputs together
 *  (the aria-controls / htmlFor / id pairs), keyed by row id so an id never
 *  moves to another row. Internal identifiers, never UI text. */
const rowDomIds = (idBase: string, rowId: string) => ({
  formId: `${idBase}-item-${rowId}-form`,
  nameId: `${idBase}-item-${rowId}-name`,
  categorySelectId: `${idBase}-item-${rowId}-category`,
  quantityId: `${idBase}-item-${rowId}-quantity`,
  unitPriceId: `${idBase}-item-${rowId}-unit-price`,
  lineTotalId: `${idBase}-item-${rowId}-line-total`,
})

/** The check screen's line-items card: one collapsed row per read item, the
 *  shipped five-input row editor openable under every row, exact subtotals
 *  and a reconciliation line against the transaction's total. The rows are
 *  controlled: the host owns the rows state this card edits. There is no
 *  width branch anywhere - the same tree renders at every tier, so an open
 *  row and its typed text survive a resize across a breakpoint. */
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
  const idBase = useId()
  // The open row is tracked by row id, so removing or restoring rows needs no
  // index bookkeeping.
  const [expandedId, setExpandedId] = useState<string | null>(null)
  // Set only on Add; cleared the first time the new card's Name input receives
  // focus. Drives desktop-only autofocus through pure event wiring.
  const [justAddedId, setJustAddedId] = useState<string | null>(null)

  const flags = flaggedRowIds ?? NO_ROW_FLAGS

  const updateRow = (rowId: string, patch: Partial<Row>) => {
    onChange(rows.map((r) => (r.id === rowId ? { ...r, ...patch } : r)))
    // Any edit clears that row's low-confidence flag.
    onRowChecked?.(rowId)
  }

  const removeRow = (rowId: string) => onChange(rows.filter((r) => r.id !== rowId))

  const handleAdd = () => {
    const row = emptyRow()
    onChange([...rows, row])
    setExpandedId(row.id)
    setJustAddedId(row.id)
  }

  // An Escape pressed inside an open row is consumed here: the row is an
  // inline editor on the page, and a host that closes on Escape (the check
  // screen's overlays) must not act on the same key. Focus returns to the
  // header button - the region's sibling, always just before it.
  const handleRegionKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    const header = event.currentTarget.previousElementSibling
    if (header instanceof HTMLElement) header.focus()
    setExpandedId(null)
  }

  const categoryNameById = (id: number | null | undefined): string | null => {
    if (id == null) return null
    const label = categoryOptions.find((option) => option.value === id)?.label
    return typeof label === 'string' ? label : null
  }
  const txCategoryName = categoryNameById(transactionCategoryId)
  const itemCategoryOptions: SelectOption<number>[] = [
    {
      value: INHERIT_CATEGORY,
      label: t('items.inheritOption', { category: txCategoryName ?? t('form.uncategorized') }),
    },
    ...categoryOptions,
  ]
  const remainderSelectId = `${idBase}-remainder-category`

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
      <h2 className="text-sm font-medium text-text">{t('record.itemsTitle')}</h2>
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
          {rows.map((row) => {
            const isOpen = expandedId === row.id
            const flagged = flags.has(row.id)
            const autoFocusName = justAddedId === row.id
            // The collapsed subline: the quantity, then the unit price when it
            // is set, then the row's effective category (its own, else the
            // transaction's).
            const effectiveCategoryName = categoryNameById(row.categoryId ?? transactionCategoryId)
            const ids = rowDomIds(idBase, row.id)

            return (
              <div key={row.id} className={cardShell(isOpen, flagged)}>
                <button
                  type="button"
                  onClick={() => setExpandedId((current) => (current === row.id ? null : row.id))}
                  aria-expanded={isOpen}
                  aria-controls={ids.formId}
                  className={`w-full flex items-center justify-between gap-3 text-sm text-left active:bg-surface-hover ${
                    isOpen ? '' : 'hover:bg-surface-hover'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className={`min-w-0 truncate ${row.name.trim() ? 'text-text' : 'text-text-muted'}`}>
                        {row.name.trim() || t('items.untitled')}
                      </span>
                      {flagged && <span className={CHECK_CHIP}>{t(CHIP_LABEL_KEY)}</span>}
                    </span>
                    <div className="text-[10px] font-mono text-text-muted truncate">
                      {row.quantity}
                      {row.unit_price ? ` × ${row.unit_price}` : ''}
                      {effectiveCategoryName ? ` · ${effectiveCategoryName}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {/* The line total as typed, never a product: the shipped
                        list previews quantity x unit price through a float. */}
                    <span className={`font-mono whitespace-nowrap ${row.line_total ? 'text-text' : 'text-text-muted'}`}>
                      {row.line_total || NO_AMOUNT}
                    </span>
                    <ChevronDown
                      size={14}
                      strokeWidth={1.5}
                      aria-hidden="true"
                      className={`text-text-muted transition-transform ${isOpen ? 'rotate-180' : ''}`}
                    />
                  </div>
                </button>

                {isOpen && (
                  <div
                    id={ids.formId}
                    role="region"
                    aria-label={t('items.detailsAria')}
                    onKeyDown={handleRegionKeyDown}
                    className="mt-3 border-t border-border pt-3 space-y-2"
                  >
                    <div>
                      <label className={labelClass} htmlFor={ids.nameId}>{t('items.nameLabel')}</label>
                      <input
                        id={ids.nameId}
                        value={row.name}
                        onChange={(e) => updateRow(row.id, { name: e.target.value })}
                        // Desktop-only autofocus on Add; the onFocus self-clear
                        // means re-opening a previously-added card does not
                        // re-steal focus. Focus is pure event wiring.
                        autoFocus={autoFocusName && !isTouch}
                        onFocus={() => {
                          if (justAddedId === row.id) setJustAddedId(null)
                        }}
                        className={`${inputClass} max-sm:min-h-[44px]`}
                      />
                    </div>
                    <div>
                      <label className={labelClass} htmlFor={ids.categorySelectId}>{t('items.categoryLabel')}</label>
                      <Select
                        id={ids.categorySelectId}
                        value={row.categoryId ?? INHERIT_CATEGORY}
                        onChange={(v) => updateRow(row.id, { categoryId: v === INHERIT_CATEGORY ? null : v })}
                        options={itemCategoryOptions}
                        placeholder={t('items.categoryPlaceholder')}
                        disabled={transactionCategoryId == null}
                        searchable
                        className="w-full"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className={labelClass} htmlFor={ids.quantityId}>{t('items.quantityLabel')}</label>
                        <input
                          id={ids.quantityId}
                          value={row.quantity}
                          inputMode="decimal"
                          onChange={(e) => updateRow(row.id, { quantity: e.target.value })}
                          className={`${inputClass} max-sm:min-h-[44px]`}
                        />
                      </div>
                      <div>
                        <label className={labelClass} htmlFor={ids.unitPriceId}>{t('items.unitPriceLabel')}</label>
                        <input
                          id={ids.unitPriceId}
                          value={row.unit_price}
                          inputMode="decimal"
                          placeholder={NO_AMOUNT}
                          onChange={(e) => updateRow(row.id, { unit_price: e.target.value })}
                          className={`${inputClass} max-sm:min-h-[44px]`}
                        />
                      </div>
                    </div>
                    <div>
                      <label className={labelClass} htmlFor={ids.lineTotalId}>{t('items.lineTotalLabel')}</label>
                      <input
                        id={ids.lineTotalId}
                        value={row.line_total}
                        inputMode="decimal"
                        placeholder={NO_AMOUNT}
                        onChange={(e) => updateRow(row.id, { line_total: e.target.value })}
                        className={`${inputClass} max-sm:min-h-[44px]`}
                      />
                    </div>
                    {/* Action row - lives INSIDE the expanded form; the header
                        button holds the chip and nothing else interactive. */}
                    <div className="flex items-center justify-end gap-2 pt-1">
                      {flagged && (
                        <button type="button" onClick={() => onRowChecked?.(row.id)} className={textActionClass}>
                          {t(ITS_CORRECT_KEY)}
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={t('items.deleteAria')}
                        onClick={() => removeRow(row.id)}
                        className={`${actionBtn} hover:text-negative`}
                      >
                        <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}

          <button type="button" onClick={handleAdd} className={textActionClass}>
            <Plus size={14} strokeWidth={1.5} /> {t('items.addItem')}
          </button>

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
              aria-label={t('items.remainderAria')}
              className="bg-background border border-border rounded-sm p-3 space-y-2"
            >
              {/* The system owns the remainder's existence and size; only its
                  category is user-editable here - the check screen never
                  sends a remainder name. */}
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center px-2 py-0.5 border border-border rounded-sm font-mono text-[10px] font-medium uppercase tracking-wider bg-surface text-text-muted select-none">
                  {t('items.remainderLabel')}
                </span>
                <span className="font-mono text-xs text-text-muted whitespace-nowrap">
                  {formatAmount(difference, currency)}
                </span>
              </div>
              <p className="text-[11px] text-text-muted">{t('receipts.items.remainderOffer')}</p>
              <div>
                <label className={labelClass} htmlFor={remainderSelectId}>{t('items.categoryLabel')}</label>
                <Select
                  id={remainderSelectId}
                  value={saveControls.remainderCategoryId ?? INHERIT_CATEGORY}
                  onChange={(v) => saveControls.onRemainderCategoryIdChange(v === INHERIT_CATEGORY ? null : v)}
                  options={itemCategoryOptions}
                  placeholder={t('items.categoryPlaceholder')}
                  disabled={transactionCategoryId == null}
                  searchable
                  className="w-full"
                />
              </div>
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
