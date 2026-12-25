import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronDown, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import Select, { type SelectOption } from '../common/Select'
import { iconButtonClass, inputClass, labelClass } from '../common/formStyles'
import { parseAmountNumber } from '../../utils/amountInput'
import { editRow, hasInvalidNumber } from '../../utils/transactionItems'
import type { Row } from './TransactionItemsList'

/** Sentinel Select value for "same category as the transaction" - the shared
 *  Select cannot hold a null-valued option, and 0 can never collide with a
 *  real category id. */
const MAIN_CATEGORY = 0

/** One grid for the parts and the "Everything else" line, so their columns
 *  line up. Narrow: name and amount, then category and tools. Very narrow (a
 *  receipt card on a phone): the name has a line of its own, so it stays
 *  readable. The host sets `@container` on the list around the rows. */
export const splitGridClass =
  'grid grid-cols-[minmax(0,1fr)_8rem] items-center gap-2 @min-[600px]:grid-cols-[minmax(0,1fr)_8rem_12rem_7rem]'

const amountInputClass = `${inputClass} text-right tabular-nums`
const invalidClass = 'bg-negative-bg border-negative ring-1 ring-negative'

/** A part's category: the transaction's own first, then the categories of the
 *  same budget. */
export function SplitCategorySelect({ value, onChange, options, mainCategoryName }: {
  value: number | null
  onChange: (categoryId: number | null) => void
  options: SelectOption<number>[]
  mainCategoryName: string
}) {
  const { t } = useTranslation('transactions')
  return (
    <Select
      value={value ?? MAIN_CATEGORY}
      onChange={(next) => onChange(next === MAIN_CATEGORY ? null : next)}
      options={[{ value: MAIN_CATEGORY, label: t('items.mainCategoryOption', { category: mainCategoryName }) }, ...options]}
      aria-label={t('items.categoryLabel')}
      searchable
      className="w-full"
    />
  )
}

interface Props {
  row: Row
  onChange: (row: Row) => void
  /** A finished change that needs no blur: a picked category. */
  onCommit?: (row: Row) => void
  onRemove: () => void
  options: SelectOption<number>[]
  /** Null while the transaction has no category: a part cannot have its own. */
  mainCategoryName: string | null
  autoFocus?: boolean
  /** Extra line under the row (the receipt check's "is this right?"). */
  footer?: ReactNode
}

export default function SplitRow({ row, onChange, onCommit, onRemove, options, mainCategoryName, autoFocus, footer }: Props) {
  const { t } = useTranslation('transactions')
  const idBase = useId()
  const [showQuantity, setShowQuantity] = useState(false)
  const invalid = hasInvalidNumber(row)
  const hasQuantity = row.unit_price !== '' || (row.quantity !== '' && parseAmountNumber(row.quantity) !== 1)

  return (
    <>
      <div className={splitGridClass}>
        <input
          value={row.name}
          onChange={(e) => onChange(editRow(row, { name: e.target.value }))}
          placeholder={t('items.namePlaceholder')}
          aria-label={t('items.nameLabel')}
          maxLength={300}
          autoFocus={autoFocus}
          className={`${inputClass} @max-[320px]:col-span-2`}
        />
        <input
          value={row.line_total}
          onChange={(e) => onChange(editRow(row, { line_total: e.target.value }))}
          placeholder={t('items.amountLabel')}
          aria-label={t('items.amountLabel')}
          aria-invalid={invalid}
          inputMode="decimal"
          className={`${amountInputClass} @max-[320px]:order-2 ${invalid ? invalidClass : ''}`}
        />
        <div className={mainCategoryName === null ? 'hidden @min-[600px]:block' : 'min-w-0 @max-[320px]:order-1'}>
          {mainCategoryName !== null && (
            <SplitCategorySelect
              value={row.categoryId ?? null}
              onChange={(categoryId) => (onCommit ?? onChange)({ ...row, categoryId })}
              options={options}
              mainCategoryName={mainCategoryName}
            />
          )}
        </div>
        <div
          className={
            'flex min-w-0 items-center justify-end gap-1 @max-[320px]:order-3 @max-[320px]:col-span-2 ' +
            (mainCategoryName === null ? 'col-span-2 @min-[600px]:col-span-1' : '')
          }
        >
          <button
            type="button"
            onClick={() => setShowQuantity((shown) => !shown)}
            aria-expanded={showQuantity}
            aria-controls={`${idBase}-quantity`}
            className="flex min-w-0 items-center gap-0.5 rounded-sm text-[11px] text-text-muted hover:text-text touch-hit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
          >
            <span className={`truncate ${hasQuantity ? 'font-mono' : ''}`}>
              {hasQuantity ? [row.quantity || '1', row.unit_price].filter(Boolean).join('×') : t('items.quantityLabel')}
            </span>
            <ChevronDown size={12} strokeWidth={1.5} aria-hidden="true" className={`shrink-0 transition-transform ${showQuantity ? 'rotate-180' : ''}`} />
          </button>
          <button type="button" onClick={onRemove} aria-label={t('items.deleteAria')} className={`${iconButtonClass} min-w-8`}>
            <X size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
      </div>
      {showQuantity && (
        <div id={`${idBase}-quantity`} role="region" aria-label={t('items.quantityLabel')} className="mt-2 grid max-w-xs grid-cols-2 gap-2">
          <div>
            <label className={labelClass} htmlFor={`${idBase}-qty`}>{t('items.quantityLabel')}</label>
            <input
              id={`${idBase}-qty`}
              value={row.quantity}
              inputMode="decimal"
              onChange={(e) => onChange(editRow(row, { quantity: e.target.value }))}
              className={amountInputClass}
            />
          </div>
          <div>
            <label className={labelClass} htmlFor={`${idBase}-price`}>{t('items.unitPriceLabel')}</label>
            <input
              id={`${idBase}-price`}
              value={row.unit_price}
              inputMode="decimal"
              onChange={(e) => onChange(editRow(row, { unit_price: e.target.value }))}
              className={amountInputClass}
            />
          </div>
        </div>
      )}
      {footer}
    </>
  )
}
