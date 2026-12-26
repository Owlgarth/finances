import type { PlannedType } from '../types'

/**
 * Signed-amount presentation shared by every ledger surface (transaction
 * tables, rows and records, planned rows, recurring rules): the semantic
 * text-color class per transaction type, the ASCII sign prefix shown
 * beside amount inputs, and the accessor render sites use.
 *
 * Colors follow the ledger idiom in design/components.md - income reads
 * positive, expense negative, auto-created facet adjustments warning-toned.
 * A planned or recurring transfer has no color and no sign: the money
 * stays the user's or leaves without being spent. The adjustment key exists
 * for the transaction surfaces.
 *
 * The sign prefix is a record lookup, not a JSX literal, so the
 * i18next/no-literal-string lint stays quiet. It is decorative (the type
 * control carries the state), has no adjustment entry (a delta amount
 * signs itself), and carries the ASCII sign matching the amount input's
 * own prefix; summary text that renders a sign in place (the record
 * header) uses the ledger's minus glyph instead.
 */
export const TYPE_STYLE: Record<string, string> = {
  income: 'text-positive-text',
  expense: 'text-negative-text',
  adjustment: 'text-warning-text',
}

export const SIGN_PREFIX: Partial<Record<PlannedType, string>> = { expense: '-', income: '+' }

/** Ending of a wording key that differs by type: "Mark as paid", "Mark as
 *  received", "Mark as transferred". */
export const TYPE_SUFFIX = { expense: '', income: 'Income', transfer: 'Transfer' } as const satisfies Record<PlannedType, string>

/** Semantic color class for a signed amount; empty for an unknown type. */
export function signedAmountClass(type: string): string {
  return TYPE_STYLE[type] ?? ''
}
