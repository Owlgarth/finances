import { useQuery } from '@tanstack/react-query'
import { transfersApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import type { TransferPerson } from '../types'

/** Everyone money was sent to or received from, one row per person and
 *  currency. Keyed inside the ['transfers'] family, so every transfer save
 *  and delete refreshes it. */
export function useTransferPeople(): { people: TransferPerson[]; names: string[] } {
  const { workspace } = useWorkspace()
  const { data: people = [] } = useQuery({
    queryKey: wsKey(workspace?.id, ['transfers', 'people']),
    queryFn: transfersApi.people,
  })
  return { people, names: [...new Set(people.map((person) => person.name))] }
}
