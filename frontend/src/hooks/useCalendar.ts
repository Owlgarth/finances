// One query per visible calendar range: /reports/calendar answers every
// day of the range with entries, per-currency totals, the whole-range
// summary and the overdue section. The range is date-keyed (each visible
// window mints its own cache entry), so the family stays deliberately
// separate from the list families it aggregates - mutations booked from
// the calendar invalidate this prefix directly.

import { useQuery } from '@tanstack/react-query'
import { reportsApi } from '../api/client'
import type { CalendarLayerValue } from '../types'

export interface CalendarQuery {
  from: string
  to: string
  /** Entry layers to include; null = the endpoint default (all but
   *  transfers). */
  layers: CalendarLayerValue[] | null
}

/** The per-day cap: the Day and Week views list whole days, so the
 *  request tops the endpoint's 1-50 range (a day with more left shows a
 *  count line or a "Show all" path into the Day view); Month caps its
 *  own render per cell and reads the remainder from `more`. */
const PER_DAY = 50

export function useCalendar({ from, to, layers }: CalendarQuery) {
  // Every request param rides the cache key with the same value the
  // queryFn sends, so a layers change can never serve another layer set's
  // window from cache.
  const layersKey = layers !== null && layers.length > 0 ? layers.join(',') : ''
  return useQuery({
    queryKey: ['calendar', from, to, layersKey],
    queryFn: () =>
      reportsApi.calendar({
        start_date: from,
        end_date: to,
        per_day: PER_DAY,
        ...(layers !== null && layers.length > 0 ? { layers } : {}),
      }),
  })
}
