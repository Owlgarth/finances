// Entry actions the calendar offers on a pending planned item: pay it as
// planned, or move it to another date. The data logic lives here (the
// useDomain pattern applied per resource) so the chip, the day-list row and
// the Month grid's drag all share one set of mutations. The calendar's own
// range windows are a query family separate from the lists they aggregate
// (see useCalendar), so every action here also invalidates the ['calendar']
// prefix directly - the refetch the calendar page is waiting on.

import { useNavigate } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { plannedTransactionsApi, type PlannedInput } from '../api/client'
import { wsKey } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import type { CalendarEntry } from '../types'
import UndoToast from '../components/common/UndoToast'
import { usePlannedPayment } from './usePlannedPayment'
import { getApiErrorMessage } from '../utils/errors'
import { asksReceivedAmount } from '../utils/transferSide'
import { formatShortDate } from '../utils/format'

/** The undo window: the notice holds five seconds, the same window the
 *  deferred deletes and the pay notice use. */
const UNDO_WINDOW_MS = 5000

/** What one move committed: everything the reverse move (Undo) needs to
 *  put the item back - the full-replace payload it sent, with the original
 *  date swapped in at undo time. */
interface MoveCommit {
  id: number
  name: string
  fromDate: string
  toDate: string
  payload: PlannedInput
}

/** The entry-action bag the calendar components consume. `openMovePicker`
 *  is page-owned (the page hosts one shared date picker for every menu), so
 *  the page composes it around the hook's returned mutations. */
export interface CalendarEntryActions {
  /** Pay a pending planned item as planned; the pay notice offers Undo. */
  markPaid: (entry: CalendarEntry) => void
  /** Move a pending planned item to another date, with an Undo notice. */
  moveTo: (entry: CalendarEntry, toDate: string) => void
  /** Open the page's shared move-to-date picker for the item. */
  openMovePicker: (entry: CalendarEntry) => void
  /** True while a pay or move request is in flight - menus disable. */
  pending: boolean
}

export function useCalendarPlannedActions() {
  const navigate = useNavigate()
  const { t } = useTranslation('calendar')
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  // markPaid resolves to null after its own error toast; the pay/unpay
  // mutations inside already refresh their families.
  const payment = usePlannedPayment()

  const invalidateCalendar = () => {
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['calendar']) })
  }

  // Paying as planned is id-keyed, so the entry is enough to start - the
  // fetched row feeds the pay hook its PlannedTransaction and proves the
  // item is still pending (it may have been paid elsewhere since the
  // calendar rendered it).
  const markPaid = (entry: CalendarEntry) => {
    void (async () => {
      try {
        const row = await plannedTransactionsApi.get(entry.id)
        if (row.status !== 'pending') return
        // What arrives in another currency has to be typed in first.
        if (asksReceivedAmount(row)) {
          navigate(`/planned/${row.id}/pay`)
          return
        }
        await payment.markPaid(row)
        invalidateCalendar()
      } catch (error) {
        // The wording follows the item, as the entry menus' labels do.
        const suffix = entry.type === 'income' ? 'Income' : entry.type === 'transfer' ? 'Transfer' : ''
        toast.error(getApiErrorMessage(error, t(`payFailed${suffix}`)))
      }
    })()
  }

  // Undo is the reverse move: the same full-replace echo with the original
  // date. No success toast - the item landing back on its day is the
  // feedback (and the move notice just closed). Declared before the move
  // it reverses, so the move's notice button references a completed
  // declaration.
  const undoMutation = useMutation({
    mutationFn: (commit: MoveCommit) =>
      plannedTransactionsApi.update(commit.id, { ...commit.payload, planned_date: commit.fromDate }),
    onSuccess: () => {
      invalidateCalendar()
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['planned']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-summary']) })
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('moveFailed'))),
  })

  // A move is a one-field change on a full-replace PUT: the row is fetched,
  // every stored field is echoed verbatim, only the date differs. The echo
  // is load-bearing - an omitted key would reset the field server-side -
  // and the pending guard keeps a paid item's transaction date untouched
  // (a paid item's date belongs to its transaction).
  const moveMutation = useMutation({
    mutationFn: async ({ entry, toDate }: { entry: CalendarEntry; toDate: string }): Promise<MoveCommit | null> => {
      const row = await plannedTransactionsApi.get(entry.id)
      if (row.status !== 'pending') return null
      const payload: PlannedInput = {
        name: row.name,
        amount: row.amount,
        type: row.type,
        account_id: row.account_id,
        currency_code: row.currency_code,
        category_id: row.category_id,
        to_account_id: row.to_account_id,
        counterparty: row.counterparty,
        planned_date: toDate,
        status: row.status,
      }
      await plannedTransactionsApi.update(row.id, payload)
      return { id: row.id, name: row.name, fromDate: row.planned_date, toDate, payload }
    },
    onSuccess: (commit) => {
      if (commit === null) return
      invalidateCalendar()
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['planned']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-summary']) })
      const toastId = `calendar-moved-${commit.id}`
      toast.success(
        <UndoToast
          message={t('movedToast', { name: commit.name, date: formatShortDate(commit.toDate) })}
          onUndo={() => {
            toast.dismiss(toastId)
            undoMutation.mutate(commit)
          }}
        />,
        { duration: UNDO_WINDOW_MS, id: toastId },
      )
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('moveFailed'))),
  })

  const moveTo = (entry: CalendarEntry, toDate: string) => {
    // Dropping on the item's own day is not a move; a silent no-op keeps
    // the drag honest without rewarding it with a notice.
    if (toDate === entry.start_date) return
    moveMutation.mutate({ entry, toDate })
  }

  return {
    markPaid,
    moveTo,
    pending: payment.isPending || moveMutation.isPending || undoMutation.isPending,
  }
}
