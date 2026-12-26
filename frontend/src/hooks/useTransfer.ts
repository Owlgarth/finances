import { useQuery } from '@tanstack/react-query'
import { transfersApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'

/** One transfer by id, under the key the transfer pages use. */
export function useTransfer(id: number | null) {
  const { workspace } = useWorkspace()
  return useQuery({
    queryKey: wsKey(workspace?.id, ['transfers', 'detail', id]),
    queryFn: () => transfersApi.get(id!),
    enabled: id != null,
  })
}
