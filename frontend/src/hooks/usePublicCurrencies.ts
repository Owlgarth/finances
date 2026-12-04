import { useQuery } from '@tanstack/react-query'
import { currenciesApi } from '../api/client'

/** The public ISO 4217 catalog for signed-out surfaces (the register form).
 *  Global reference data served without an auth header and cached
 *  server-side for a day, so the plain query defaults are enough: no
 *  focus-refetch override (nothing mutates it, so no cross-tab convergence
 *  is needed) and no workspace keep-set membership (a workspace switch may
 *  drop the entry; the next mount refetches it for free). */
export function usePublicCurrencies() {
  return useQuery({
    queryKey: ['public-currencies'],
    queryFn: () => currenciesApi.publicCatalog(),
  })
}
