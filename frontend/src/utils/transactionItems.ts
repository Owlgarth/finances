import type { TFunction } from 'i18next'
import type { Transaction, TransactionItemInput } from '../types'
import { normalizeAmountInput, parseAmountNumber } from './amountInput'
import { getNumberStyle } from './format'

/**
 * Editing-row shape this module normalizes - structural on purpose:
 * TransactionItemsList's `Row` also carries a stable `id` and a parsed
 * receipt's items also carry `confidence`; both satisfy this without
 * importing each other. `categoryId` is optional so rows built by
 * surfaces without per-item categories yet still pass through unchanged.
 */
interface RowLike {
  name: string
  quantity: string
  unit_price: string
  line_total: string
  categoryId?: number | null
}

/** A fresh, empty part. */
export const emptyRow = () => ({
  id: crypto.randomUUID(),
  name: '',
  quantity: '1',
  unit_price: '',
  line_total: '',
  categoryId: null,
})

/** A stored quantity ("0.782", "2.000") as the user would type it. The decimal
 *  separator must follow the number style: with a decimal comma, "0.782" reads
 *  as the grouped integer 782. */
export const quantityToInput = (wire: string): string => {
  const plain = wire.includes('.') ? wire.replace(/\.?0+$/, '') : wire
  return getNumberStyle() === 'eu' ? plain.replace('.', ',') : plain
}

/** A row that will be saved: it has a name or money. A row holding only a
 *  category carries nothing yet, so it stays in the editor. */
export const isFilledRow = (row: RowLike): boolean =>
  row.name.trim() !== '' || row.line_total !== '' || row.unit_price !== ''

/** Whole cents of a typed amount, null when it is not an amount. */
const toCents = (raw: string): number | null => {
  const parsed = parseAmountNumber(raw)
  return parsed === null ? null : Math.round(parsed * 100)
}

/** Quantity x unit price in cents, null until both are amounts. An empty
 *  quantity reads as 1, the row's own default. */
const productCents = (row: RowLike): number | null => {
  const quantity = row.quantity === '' ? 1 : parseAmountNumber(row.quantity)
  const unitPrice = parseAmountNumber(row.unit_price)
  return quantity === null || unitPrice === null ? null : Math.round(quantity * unitPrice * 100)
}

/** The row's money in cents: its amount, else quantity x unit price, else
 *  nothing. Mirrors the backend's rule. */
const rowCents = (row: RowLike): number =>
  (row.line_total !== '' ? toCents(row.line_total) : productCents(row)) ?? 0

/** True when a typed number in the row cannot be read or is negative. */
export const hasInvalidNumber = (row: RowLike): boolean =>
  [row.quantity, row.unit_price, row.line_total].some((raw) => {
    if (raw === '') return false
    const parsed = parseAmountNumber(raw)
    return parsed === null || parsed < 0
  }) || parseAmountNumber(row.quantity) === 0

/**
 * What the parts leave of the transaction's amount.
 *
 * Worked examples (pinned in transactionItems.test.ts; `row(x)` has the
 * amount x):
 *   splitBalance([row('140'), row('30')], '189.99') -> { rest: 19.99, over: 0 }
 *   splitBalance([row('0.1'), row('0.2')], '0.30')  -> { rest: 0, over: 0 }
 *   splitBalance([row('200')], '189.99')            -> { rest: 0, over: 10.01 }
 *   splitBalance([row('5')], '')                    -> null (no amount yet)
 */
export function splitBalance(rows: RowLike[], amount: string): { rest: number; over: number } | null {
  const total = toCents(amount)
  if (total === null) return null
  const difference = Math.abs(total) - rows.reduce((sum, row) => sum + rowCents(row), 0)
  return { rest: Math.max(difference, 0) / 100, over: Math.max(-difference, 0) / 100 }
}

/**
 * Applies an edit to a row. The amount follows quantity x unit price while it
 * is empty or still equal to that product; an amount the user typed, or one a
 * receipt printed with a discount in it, stays as it is.
 */
export function editRow<T extends RowLike>(row: T, patch: Partial<RowLike>): T {
  const next = { ...row, ...patch }
  if (patch.quantity === undefined && patch.unit_price === undefined) return next
  const before = productCents(row)
  const follows = row.line_total === '' || (before !== null && toCents(row.line_total) === before)
  const after = productCents(next)
  return follows && after !== null ? { ...next, line_total: (after / 100).toFixed(2) } : next
}

/** The name a part without one is saved under: its category's, else `other`. */
export const itemFallbackName =
  (categoryOptions: ReadonlyArray<{ value: number; label: unknown }>, transactionCategoryId: number | null, other: string) =>
  (row: RowLike): string => {
    const label = categoryOptions.find((o) => o.value === (row.categoryId ?? transactionCategoryId))?.label
    return typeof label === 'string' ? label : other
  }

/** The category a list shows for a transaction: every one it is split over,
 *  else its own (null when it has none). */
export const categoryText = (
  transaction: Pick<Transaction, 'category_name' | 'split_category_names'>,
  t: TFunction<'transactions'>,
): string | null => {
  const names = transaction.split_category_names ?? []
  return names.length > 0 ? t('splitCategories', { categories: names.join(', ') }) : transaction.category_name
}

/** The wire's dot-decimal shape; the raw text when it is not an amount, so
 *  the server names the problem instead of the value being lost. */
const wireAmount = (raw: string): string => normalizeAmountInput(raw) ?? raw

/**
 * Row[] (editing shape) -> TransactionItemInput[] (API payload shape).
 * Drops rows that hold nothing, defaults quantity to '1', converts '' -> null,
 * and carries the row's explicit category across the seam (null or absent
 * = inherit the transaction's category). A row with money but no name is
 * saved under `fallbackName(row)`, never dropped. This module is the ONE
 * place the camelCase row shape maps onto the snake_case payload shape -
 * extend it here, never re-inline the mapping at a call site.
 */
export const rowsToItems = <T extends RowLike>(rows: T[], fallbackName: (row: T) => string): TransactionItemInput[] =>
  rows.filter(isFilledRow).map((r) => ({
    name: r.name.trim() || fallbackName(r),
    quantity: r.quantity === '' ? '1' : wireAmount(r.quantity),
    unit_price: r.unit_price === '' ? null : wireAmount(r.unit_price),
    line_total: r.line_total === '' ? null : wireAmount(r.line_total),
    category_id: r.categoryId ?? null,
  }))
