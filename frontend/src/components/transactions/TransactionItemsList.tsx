import { useState } from 'react'
import { AlertTriangle, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { formatAmount } from '../../utils/format'
import { emptyRow, hasInvalidNumber, isFilledRow, splitBalance } from '../../utils/transactionItems'
import type { SelectOption } from '../common/Select'
import SplitRow, { SplitCategorySelect, splitGridClass } from './SplitRow'

export interface Row {
  /** Stable per-row identity, so focus never jumps when a row is removed. */
  id: string
  name: string
  quantity: string
  unit_price: string
  line_total: string
  /** Explicit per-item category override; null or absent = inherit the
   *  transaction's category (the backend COALESCEs on read). Optional so a
   *  row factory can leave it out when it has nothing to say. */
  categoryId?: number | null
}

interface Props {
  rows: Row[]
  onChange: (rows: Row[]) => void
  /** A change that is finished without a blur: a picked category or a removed
   *  part. Called after onChange, for a host that saves as the user edits. */
  onCommit?: () => void
  /** The transaction's amount, as typed. */
  amount: string
  currencyCode?: string | null
  /** Categories of the transaction category's budget. */
  categoryOptions: SelectOption<number>[]
  /** Null while the transaction has no category: parts cannot have their own,
   *  because their budget is unknown. */
  transactionCategoryId: number | null
  /** The category of "Everything else"; null = the transaction's. */
  restCategoryId: number | null
  onRestCategoryIdChange: (categoryId: number | null) => void
  /** A stored custom name of the "Everything else" line. */
  restName?: string
}

/** The parts of a split transaction: one line per part and, under them, what
 *  is left of the amount. The server keeps that last line; it is shown here
 *  and only its category can be changed. The host renders the way in: with no
 *  rows there is nothing to show. */
export default function TransactionItemsList({
  rows,
  onChange,
  onCommit,
  amount,
  currencyCode,
  categoryOptions,
  transactionCategoryId,
  restCategoryId,
  onRestCategoryIdChange,
  restName = '',
}: Props) {
  const { t } = useTranslation('transactions')
  const isTouch = useIsTouch()
  const [addedId, setAddedId] = useState<string | null>(null)

  const commit = (next: Row[]) => {
    onChange(next)
    onCommit?.()
  }
  const withRow = (row: Row) => rows.map((r) => (r.id === row.id ? row : r))

  const mainLabel = categoryOptions.find((o) => o.value === transactionCategoryId)?.label
  const mainCategoryName =
    transactionCategoryId === null ? null : typeof mainLabel === 'string' ? mainLabel : t('items.mainCategory')

  const balance = splitBalance(rows, amount)
  const money = (value: number) => formatAmount(value.toFixed(2), currencyCode ?? undefined)

  return (
    <div className="@container space-y-2">
      <ul className="divide-y divide-border border-y border-border">
        {rows.map((row) => (
          <li key={row.id} className="py-2">
            <SplitRow
              row={row}
              onChange={(next) => onChange(withRow(next))}
              onCommit={(next) => commit(withRow(next))}
              onRemove={() => commit(rows.filter((r) => r.id !== row.id))}
              options={categoryOptions}
              mainCategoryName={mainCategoryName}
              // The first part appears because the user asked to split.
              autoFocus={!isTouch && (row.id === addedId || (rows.length === 1 && !isFilledRow(row)))}
            />
          </li>
        ))}
        {balance !== null && balance.rest > 0 && rows.some(isFilledRow) && (
          <li className={`${splitGridClass} py-2`}>
            <span className="min-w-0 truncate text-sm text-text-muted">{restName || t('items.restLabel')}</span>
            <span className="px-2 text-right font-mono text-xs tabular-nums whitespace-nowrap text-text-muted">{money(balance.rest)}</span>
            {mainCategoryName !== null && (
              <SplitCategorySelect
                value={restCategoryId}
                onChange={(next) => {
                  onRestCategoryIdChange(next)
                  onCommit?.()
                }}
                options={categoryOptions}
                mainCategoryName={mainCategoryName}
              />
            )}
          </li>
        )}
      </ul>

      <button
        type="button"
        onClick={() => {
          const row = emptyRow()
          onChange([...rows, row])
          setAddedId(row.id)
        }}
        className="inline-flex items-center gap-1 rounded-sm text-xs font-medium text-primary hover:text-primary-hover touch-hit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
      >
        <Plus size={14} strokeWidth={1.5} aria-hidden="true" /> {t('items.addPart')}
      </button>

      {mainCategoryName === null && <p className="text-xs text-text-muted">{t('items.needsCategory')}</p>}
      {rows.some(hasInvalidNumber) ? (
        <p role="alert" className="flex items-center gap-1 text-xs text-negative-text">
          <AlertTriangle size={14} strokeWidth={1.5} className="shrink-0" /> {t('items.invalid')}
        </p>
      ) : (
        balance !== null && balance.over > 0 && (
          <p role="alert" className="flex items-center gap-1 text-xs text-negative-text">
            <AlertTriangle size={14} strokeWidth={1.5} className="shrink-0" /> {t('items.over', { amount: money(balance.over) })}
          </p>
        )
      )}
    </div>
  )
}
