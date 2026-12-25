import type { Transfer } from '../types'

/** Where the money goes: between two accounts of the workspace, to a person,
 *  or from a person. */
export type TransferKind = 'own' | 'sent' | 'received'

export const TRANSFER_KINDS: readonly TransferKind[] = ['own', 'sent', 'received']

export function transferKind(transfer: Pick<Transfer, 'from_account_id' | 'to_account_id'>): TransferKind {
  if (transfer.to_account_id === null) return 'sent'
  return transfer.from_account_id === null ? 'received' : 'own'
}
