import type { Category, ParsedReceipt, ReceiptSuggestions, TransactionItemInput } from '../types'
import type { Row } from '../components/transactions/TransactionItemsList'
import type { TransactionFormInitialValues } from '../hooks/useTransactionForm'
import { sumAmounts, subtractAmounts } from './format'
import { isFilledRow, quantityToInput } from './transactionItems'

// Below this confidence a read value needs a person to check it (parser contract v1).
export const RECEIPT_LOW_CONFIDENCE = 0.7

/** A value of the transaction a receipt becomes. */
export type SeedField =
  | 'description'
  | 'date'
  | 'currencyCode'
  | 'amount'
  | 'categoryId'
  | 'accountId'
  | 'items'

/** One parser warning: its code, the value it is about, and the catalog key of the
 *  sentence that explains it. */
export interface MappedWarning {
  code: string
  key: string
  field: SeedField | 'receipt'
}

// Each warning code of parser contract v1 (docs/parser-contract.md), in the contract's
// order: the value it is about ('receipt' when it is about the whole receipt) and the
// key of its sentence. A code the contract adds later is ignored until it is listed here.
const WARNING_MAP: ReadonlyArray<MappedWarning> = [
  { code: 'currency_inferred', key: 'receipts.warnings.currencyInferred', field: 'currencyCode' },
  { code: 'total_missing', key: 'receipts.warnings.totalMissing', field: 'amount' },
  { code: 'total_mismatch', key: 'receipts.warnings.totalMismatch', field: 'items' },
  { code: 'item_math_mismatch', key: 'receipts.warnings.itemMathMismatch', field: 'items' },
  { code: 'partially_readable', key: 'receipts.warnings.partiallyReadable', field: 'receipt' },
  { code: 'multi_page_merged', key: 'receipts.warnings.multiPageMerged', field: 'receipt' },
  { code: 'discount_lines_folded', key: 'receipts.warnings.discountLinesFolded', field: 'items' },
  { code: 'total_not_in_source', key: 'receipts.warnings.totalNotInSource', field: 'amount' },
  { code: 'ocr_unavailable', key: 'receipts.warnings.ocrUnavailable', field: 'receipt' },
]

/** The warnings of a result that the contract defines, in the contract's order. A code
 *  the contract does not define is left out. */
export function warningsFor(result: ParsedReceipt | null): MappedWarning[] {
  if (!result) return []
  return WARNING_MAP.filter((warning) => result.warnings.includes(warning.code))
}

/** How many values of a result need checking before the receipt is saved: the description,
 *  date, currency, total and item list, each counted once when it was read unsurely or a
 *  warning is about it, plus each line item read unsurely. A value the parser did not find
 *  counts only when a warning is about it. A warning about the whole receipt adds nothing:
 *  it is about no single value. */
export function countValuesToCheck(result: ParsedReceipt | null): number {
  if (!result) return 0
  const flaggedByWarning = new Set(warningsFor(result).map((warning) => warning.field))
  const needsCheck = (field: SeedField, wasRead: boolean, confidence: number) =>
    flaggedByWarning.has(field) || (wasRead && confidence < RECEIPT_LOW_CONFIDENCE)
  const values = [
    needsCheck('description', result.merchant !== null, result.confidence.merchant),
    needsCheck('date', result.date !== null, result.confidence.date),
    needsCheck('currencyCode', result.currency !== null, result.confidence.currency),
    needsCheck('amount', result.total !== null, result.confidence.total),
    needsCheck('items', result.items.length > 0, result.confidence.items),
  ]
  return values.filter(Boolean).length + result.items.filter((item) => item.confidence < RECEIPT_LOW_CONFIDENCE).length
}

// ---- The check screen's seed ----

/** Where a seeded value comes from. `read`: read from the receipt and trusted as it
 *  is. `check`: needs a person to look at it. `suggested`: the workspace's history. */
export type FieldSource = 'read' | 'check' | 'suggested'

/** The fields the receipt itself carries. History can only suggest the other two. */
export type ReadField = 'description' | 'date' | 'currencyCode' | 'amount' | 'items'

/** What the seed needs to know about a workspace category. */
export type SeedCategory = Pick<Category, 'id' | 'budget_id' | 'is_archived'>

/** What the check screen starts from. */
export interface ReceiptSeed {
  /** The values the form hook is seeded with. */
  values: TransactionFormInitialValues
  /** Per field, where its value came from. A field that was neither read nor flagged
   *  has no entry. */
  sources: Partial<Record<SeedField, FieldSource>>
  /** The contract's warnings about the result, in the contract's order. */
  warnings: MappedWarning[]
  /** The merchant as printed, for the screen that shows it beside the description. */
  receiptDescription: string | null
  /** Per item, true when the item was read under the review line. */
  itemFlags: boolean[]
  /** `toCheck` is the list's count, so the list row and this screen always agree. */
  summary: { read: number; toCheck: number }
}

const READ_FIELDS: readonly ReadField[] = ['description', 'date', 'currencyCode', 'amount', 'items']

/** Whether the parser found a field and how sure it is of what it found: the two
 *  facts the count above reads, kept beside it so the two can never disagree. */
const READ_FACTS: Record<Exclude<ReadField, 'items'>, (result: ParsedReceipt) => [boolean, number]> = {
  description: (r) => [r.merchant !== null, r.confidence.merchant],
  date: (r) => [r.date !== null, r.confidence.date],
  currencyCode: (r) => [r.currency !== null, r.confidence.currency],
  amount: (r) => [r.total !== null, r.confidence.total],
}

/** True when the parser found the field. */
const wasRead = (result: ParsedReceipt, field: ReadField): boolean =>
  field === 'items' ? result.items.length > 0 : READ_FACTS[field](result)[0]

/** True when the field was read and sits under the review line. */
export const isLowRead = (result: ParsedReceipt, field: ReadField): boolean => {
  const confidence = field === 'items' ? result.confidence.items : READ_FACTS[field](result)[1]
  return wasRead(result, field) && confidence < RECEIPT_LOW_CONFIDENCE
}

/** How many of a result's to-check values one field carries: the count above, split
 *  per field so the check screen can take them off one field at a time. Over the five
 *  fields the parts add up to countValuesToCheck(result). */
export function valuesToCheckOf(result: ParsedReceipt, field: ReadField): number {
  const flagged = warningsFor(result).some((warning) => warning.field === field) || isLowRead(result, field)
  const lowItems =
    field === 'items' ? result.items.filter((item) => item.confidence < RECEIPT_LOW_CONFIDENCE).length : 0
  return (flagged ? 1 : 0) + lowItems
}

/** The summary once some sources changed: `read` counts the fields whose source is
 *  `read`, and `toCheck` is the list's count minus what every field that is no longer
 *  marked `check` carried. With the sources as seeded it is the seed's summary. */
export function liveSummary(
  result: ParsedReceipt,
  sourceOf: (field: SeedField) => FieldSource | undefined,
): { read: number; toCheck: number } {
  let read = 0
  let cleared = 0
  for (const field of READ_FIELDS) {
    const source = sourceOf(field)
    if (source === 'read') read += 1
    if (source !== 'check') cleared += valuesToCheckOf(result, field)
  }
  return { read, toCheck: countValuesToCheck(result) - cleared }
}

/** TransactionItemInput[] (API payload shape) to Row[] (table editing shape). A row
 *  takes the item category at its position when the list has one; every other row
 *  inherits the transaction's category. */
export const itemsToRows = (items: TransactionItemInput[], itemCategoryIds: readonly (number | null)[] = []): Row[] =>
  items.map((item, index) => ({
    id: crypto.randomUUID(),
    name: item.name,
    quantity: quantityToInput(item.quantity ?? '1'),
    unit_price: item.unit_price ?? '',
    line_total: item.line_total ?? '',
    categoryId: itemCategoryIds[index] ?? null,
  }))

/** The receipt's currency as the workspace spells it, or undefined when the currency
 *  is missing or the workspace cannot book it. */
const enabledCurrencyCode = (result: ParsedReceipt, enabledCurrencyCodes: readonly string[]): string | undefined => {
  const read = result.currency
  if (!read) return undefined
  return enabledCurrencyCodes.find((code) => code.toUpperCase() === read.toUpperCase())
}

/** The category an id stands for, while the workspace still has it unarchived. */
const usableCategory = (
  categories: readonly SeedCategory[],
  id: number | null | undefined,
): SeedCategory | undefined =>
  id == null ? undefined : categories.find((category) => category.id === id && !category.is_archived)

export function mapReceiptToSeed(
  result: ParsedReceipt,
  suggestions: ReceiptSuggestions | null,
  enabledCurrencyCodes: readonly string[],
  categories: readonly SeedCategory[],
): ReceiptSeed {
  // A receipt describes a purchase: the form seeds an expense, never an adjustment.
  const values: TransactionFormInitialValues = {
    type: 'expense',
    description: suggestions?.description ?? result.merchant ?? '',
    amount: result.total ?? '',
  }
  if (result.date) values.date = result.date
  const currencyCode = enabledCurrencyCode(result, enabledCurrencyCodes)
  if (currencyCode) values.currencyCode = currencyCode
  if (suggestions?.account_id != null) values.accountId = suggestions.account_id

  // The server refuses an item category from another budget. So a suggested category
  // brings its own budget, and only the suggested item categories of that same budget
  // are seeded; every other item inherits the transaction's category. Without a
  // suggested category nothing is seeded for the items either.
  const suggested = usableCategory(categories, suggestions?.category_id)
  if (suggested) {
    values.categoryId = suggested.id
    values.budgetId = suggested.budget_id
  }
  values.rows = itemsToRows(
    result.items,
    (suggestions?.item_category_ids ?? []).map((id) => {
      const category = usableCategory(categories, id)
      return category && suggested && category.budget_id === suggested.budget_id ? category.id : null
    }),
  )

  // A check is never lifted by a suggestion: the parser contract asks for a review
  // of every unsure read and of every warning, whatever history proposes. The
  // suggested value is still the one seeded.
  const sources: Partial<Record<SeedField, FieldSource>> = {}
  for (const field of READ_FIELDS) {
    if (valuesToCheckOf(result, field) > 0) sources[field] = 'check'
    else if (wasRead(result, field)) sources[field] = 'read'
  }
  if (suggestions?.description != null && sources.description !== 'check') sources.description = 'suggested'
  if (values.categoryId !== undefined) sources.categoryId = 'suggested'
  if (suggestions?.account_id != null) sources.accountId = 'suggested'

  return {
    values,
    sources,
    warnings: warningsFor(result),
    receiptDescription: result.merchant,
    itemFlags: result.items.map((item) => item.confidence < RECEIPT_LOW_CONFIDENCE),
    summary: {
      read: READ_FIELDS.filter((field) => sources[field] === 'read').length,
      toCheck: countValuesToCheck(result),
    },
  }
}

// ---- The check screen's items card ----

/** A typed money string in the wire's plain decimal shape, or null for
 *  anything else (empty, mid-edit, grouped, e-notation). The exact helpers in
 *  format.ts hand their input to BigInt, which throws on such strings. */
const plainAmount = (value: string): string | null => (/^-?(\d+(\.\d*)?|\.\d+)$/.test(value) ? value : null)

/** One category's share of the saved items. A null categoryId is the share of
 *  the rows that inherit the transaction's category. */
export interface CategorySubtotal {
  categoryId: number | null
  amount: string
}

export interface ItemsReconciliation {
  /** Null when the sums cannot be exact, so that a footer shows no money
   *  rather than an approximation: a named row has no line total in the plain
   *  decimal shape (the server then prices it as quantity x unit price, for
   *  which there is no exact helper), the total is not an amount, or no row
   *  is saved. */
  totals: {
    /** One per effective category (the row's own, else the transaction's),
     *  in first-appearance order. */
    subtotals: CategorySubtotal[]
    itemsTotal: string
    /** The total minus the items. Positive: they are short of it and the
     *  server adds a remainder row. '0.00': they add up. A leading minus:
     *  they exceed it and the server refuses the save. */
    difference: string
  } | null
  /** Distinct effective categories among the saved rows. Above one, the items
   *  carry the categorization. */
  categoryCount: number
}

/**
 * Exact money summary of the rows that will be saved (the filled ones, the
 * ones rowsToItems keeps), in 2-decimal strings from sumAmounts and
 * subtractAmounts. The total compares by magnitude, as the items list does.
 *
 * Worked examples (docblock examples are the contract - no test file
 * pins these examples, so they are the review reference; keep them in
 * sync if the behavior ever changes). Each `row(x)` is a named row whose
 * line total is x
 * and whose category is null:
 *   the fixture rows ['4.97', '15.98', '7.81', '14.69'] against
 *     '48.60' give totals { subtotals: [{ categoryId: null, amount: '43.45' }],
 *     itemsTotal: '43.45', difference: '5.15' } and categoryCount 1
 *   reconcileItems([row('10.00'), row('15.98'), row('7.81'), row('14.69')], '48.60').totals.difference === '0.12'
 *   reconcileItems([row('6.00'), row('5.00')], '10.00').totals.difference === '-1.00'
 *   reconcileItems([row('0.10'), row('0.20')], '0.30').totals.difference === '0.00'
 *   reconcileItems([row('123456789012345.67'), row('0.33')], '1.00').totals.itemsTotal === '123456789012346.00'
 *   reconcileItems([row(''), row('5.00')], '10.00').totals === null
 *   reconcileItems([row('5.00')], 'abc').totals === null
 *   reconcileItems([row('5.00')], '-10.00').totals.difference === '5.00'
 *   rows [row('10.00') with categoryId 3, row('5.00'), row('2.00')] against
 *     '17.00' with inheritCategoryId 7 give subtotals
 *     [{ categoryId: 3, amount: '10.00' }, { categoryId: 7, amount: '7.00' }]
 *   an empty row is not saved: rows [{ ...row(''), name: ' ' }, row('5.00')]
 *     against '5.00' give difference '0.00' and categoryCount 1
 */
export function reconcileItems(rows: Row[], total: string, inheritCategoryId: number | null = null): ItemsReconciliation {
  const saved = rows.filter(isFilledRow)
  const categoryCount = new Set(saved.map((row) => row.categoryId ?? inheritCategoryId)).size
  const priced: Array<{ categoryId: number | null; amount: string }> = []
  for (const row of saved) {
    const amount = plainAmount(row.line_total)
    if (amount === null) return { totals: null, categoryCount }
    priced.push({ categoryId: row.categoryId ?? inheritCategoryId, amount })
  }
  const plainTotal = plainAmount(total.startsWith('-') ? total.slice(1) : total)
  if (priced.length === 0 || plainTotal === null) return { totals: null, categoryCount }
  const amountsByCategory = new Map<number | null, string[]>()
  for (const entry of priced) {
    amountsByCategory.set(entry.categoryId, [...(amountsByCategory.get(entry.categoryId) ?? []), entry.amount])
  }
  const itemsTotal = sumAmounts(priced.map((entry) => entry.amount))
  return {
    totals: {
      subtotals: [...amountsByCategory].map(([categoryId, amounts]) => ({ categoryId, amount: sumAmounts(amounts) })),
      itemsTotal,
      difference: subtractAmounts(plainTotal, itemsTotal),
    },
    categoryCount,
  }
}

/**
 * The rows with every explicit category the transaction cannot carry dropped to
 * inherit, so that a save is never refused for one. While the transaction has
 * a category and its budget's categories have not arrived (the list is empty)
 * nothing is judged: a seeded suggestion is not dropped before it can be
 * checked. The same array comes back when nothing changes, so a caller can
 * compare identity.
 *
 * Worked examples (a row is its categoryId):
 *   rows [3], transaction 5, options [5, 3]  -> the same array
 *   rows [3], transaction 5, options [5]     -> a new array of [null]
 *   rows [3], transaction 5, options []      -> the same array
 *   rows [3], transaction null, options [3]  -> a new array of [null]
 */
export function dropInvalidRowCategories(
  rows: Row[],
  transactionCategoryId: number | null,
  categoryOptions: ReadonlyArray<{ value: number }>,
): Row[] {
  if (transactionCategoryId !== null && categoryOptions.length === 0) return rows
  const invalid = (row: Row): boolean =>
    row.categoryId != null &&
    (transactionCategoryId === null || !categoryOptions.some((option) => option.value === row.categoryId))
  return rows.some(invalid) ? rows.map((row) => (invalid(row) ? { ...row, categoryId: null } : row)) : rows
}
