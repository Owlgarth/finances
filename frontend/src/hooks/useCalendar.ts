// One query per visible calendar range: /reports/calendar answers every
// day of the range with entries, per-currency totals, the whole-range
// summary and the overdue section. The range is date-keyed (each visible
// window mints its own cache entry), and the layers and list filters ride
// the key the same way - the family stays deliberately separate from the
// list families it aggregates, and mutations booked from the calendar
// invalidate this prefix directly.

import { useQuery } from '@tanstack/react-query'
import { reportsApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import type { CalendarLayerValue } from '../types'

export interface CalendarQuery {
  from: string
  to: string
  /** The entry layers on screen - the page's EFFECTIVE set (URL param,
   *  else the saved view, else the built-in). An empty array is the user's
   *  explicit "show nothing" and reaches the wire as a bare `layers=`; it
   *  is never the endpoint default, which only an omitted param means. */
  layers: CalendarLayerValue[]
  /** The Activity lists' account/category/currency filters, mirrored
   *  verbatim: same URL params, same wire params, same figures. */
  accountId?: number[]
  categoryId?: number[]
  currencyCode?: string[]
}

/** The per-day cap: the Day and Week views list whole days, so the
 *  request tops the endpoint's 1-50 range (a day with more left shows a
 *  count line or a "Show all" path into the Day view); Month caps its
 *  own render per cell and reads the remainder from `more`. */
const PER_DAY = 50

export function useCalendar({ from, to, layers, accountId, categoryId, currencyCode }: CalendarQuery) {
  const { workspace } = useWorkspace()
  // Every request param rides the cache key with the same value the
  // queryFn sends, so a layers or filter change can never serve another
  // selection's window from cache. The two empty layers shapes get
  // distinct keys: 'none' is the explicit empty `layers=`, which requests
  // different data than the omitted param would.
  const layersKey = layers.length > 0 ? layers.join(',') : 'none'
  return useQuery({
    queryKey: wsKey(workspace?.id, [
      'calendar', from, to, layersKey,
      accountId?.join(',') ?? '',
      categoryId?.join(',') ?? '',
      currencyCode?.join(',') ?? '',
    ]),
    queryFn: () =>
      reportsApi.calendar({
        start_date: from,
        end_date: to,
        per_day: PER_DAY,
        layers,
        account_id: accountId,
        category_id: categoryId,
        currency_code: currencyCode,
      }),
  })
}
