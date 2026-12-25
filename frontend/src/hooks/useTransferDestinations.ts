import { useQuery } from '@tanstack/react-query'
import { transfersApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import type { TransferDestination } from '../types'

const NONE: TransferDestination[] = []

/** Accounts in the user's other workspaces that money can be moved to; empty
 *  for someone with one workspace, or with read access only in the others. */
export function useTransferDestinations(): TransferDestination[] {
  const { workspace } = useWorkspace()
  const { data = NONE } = useQuery({
    queryKey: wsKey(workspace?.id, ['transfers', 'destinations']),
    queryFn: transfersApi.destinations,
  })
  return data
}
