import type { PlannedDestination, PlannedType } from '../types'

/** The destination half of a planned or recurring transfer while it is
 *  edited. Both answers are kept, so switching between them loses nothing. */
export interface TransferSide {
  kind: 'own' | 'sent'
  toAccountId: number | null
  person: string
}

export const EMPTY_SIDE: TransferSide = { kind: 'own', toAccountId: null, person: '' }

export function sideOf(row: PlannedDestination): TransferSide {
  return { kind: row.counterparty ? 'sent' : 'own', toAccountId: row.to_account_id, person: row.counterparty }
}

export function sameSide(a: TransferSide, b: TransferSide): boolean {
  return a.kind === b.kind && a.toAccountId === b.toAccountId && a.person === b.person
}

/** The request fields for the side: only the chosen answer, and nothing for
 *  a type that is not a transfer. */
export function sidePayload(type: PlannedType, side: TransferSide): { to_account_id: number | null; counterparty: string } {
  const transfer = type === 'transfer'
  return {
    to_account_id: transfer && side.kind === 'own' ? side.toAccountId : null,
    counterparty: transfer && side.kind === 'sent' ? side.person.trim() : '',
  }
}

/** The first thing missing from a transfer's sides, null when it is complete
 *  or the type is not a transfer. */
export function missingSide(type: PlannedType, fromId: number | null, side: TransferSide): 'from' | 'to' | 'same' | 'person' | null {
  if (type !== 'transfer') return null
  if (fromId === null) return 'from'
  if (side.kind === 'sent') return side.person.trim() ? null : 'person'
  if (side.toAccountId === null) return 'to'
  return side.toAccountId === fromId ? 'same' : null
}

/** True when paying needs one more answer: what arrives on an account in
 *  another currency. The one-tap payment opens the pay form then. */
export function asksReceivedAmount(row: PlannedDestination & { type: PlannedType; currency_code: string }): boolean {
  return row.type === 'transfer' && row.to_currency_code !== null && row.to_currency_code !== row.currency_code
}

/** "Main → Savings" for a transfer, the account's name for anything else. */
export function accountText(row: { account_name: string | null } & Partial<PlannedDestination>): string | null {
  return row.to_account_name ? `${row.account_name ?? ''} → ${row.to_account_name}` : row.account_name
}
