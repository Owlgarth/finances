import type { ParsedReceipt } from '../types'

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
