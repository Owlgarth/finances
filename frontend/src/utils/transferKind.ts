import type { Transfer } from '../types'

/** Where the money goes: between two accounts of the workspace, to a person,
 *  from a person, or between two workspaces. */
export type TransferKind = 'own' | 'sent' | 'received' | 'workspace'

export function transferKind(
  transfer: Pick<Transfer, 'from_account_id' | 'to_account_id' | 'is_cross_workspace'>,
): TransferKind {
  if (transfer.is_cross_workspace) return 'workspace'
  if (transfer.to_account_id === null) return 'sent'
  return transfer.from_account_id === null ? 'received' : 'own'
}

/** Whether the create form can start from this row. A move between workspaces
 *  is recorded where the money leaves, by someone with access to both. */
export function canRepeatTransfer(transfer: Transfer): boolean {
  return !transfer.is_cross_workspace || (transfer.from_account_id !== null && !transfer.locked && transfer.other_account_id !== null)
}
