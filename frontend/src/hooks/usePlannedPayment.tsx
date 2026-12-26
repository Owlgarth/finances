import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { plannedTransactionsApi, type PlannedExecuteInput } from '../api/client'
import { wsKey } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import type { PlannedTransaction } from '../types'
import { useAccounts } from './useDomain'
import { normalizeAmountInput } from '../utils/amountInput'
import { TYPE_SUFFIX } from '../utils/amountStyle'
import { resolveAccountId } from '../utils/accountSelect'
import { todayIsoDate } from '../utils/dates'
import { getApiErrorMessage } from '../utils/errors'
import ToastActions from '../components/common/ToastActions'

/** Cache refresh and success notice shared by both ways of paying a planned
 *  item. The payment creates a transaction, or a transfer for a planned
 *  transfer, so the item, those lists and the balances all refetch. The
 *  record is created in-request, so the response carries its id and the
 *  notice offers the ways onward: Undo (which unpays for real - the record
 *  is deleted and the item returns to To pay) and a link to it. */
function usePaidEffects() {
  const { t } = useTranslation('planned')
  const { workspace } = useWorkspace()
  // The Undo label is the common namespace's own (the same word the
  // UndoToast component renders); an aliased translator never renders
  // inline, so it resolves once per render.
  const { t: tCommon } = useTranslation('common')
  const undoLabel = tCommon('undo')
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  // Unpaying reverses the payment's own refreshes: the transaction is
  // gone and the item is pending again, so both families and the balances
  // refetch. The Undo lives in the pay notice, so it can fire while a
  // calendar grid is mounted, and the calendar caches its windows under
  // its own key family rather than the lists it aggregates - so its
  // prefix invalidates too and the grid restores the chip without a
  // reload. No success toast on either path - the row flipping back to
  // To pay is the feedback (and the pay notice just closed).
  const unpayMutation = useMutation({
    mutationFn: (p: PlannedTransaction) => plannedTransactionsApi.unpay(p.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['planned']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['transactions']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['transfers']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['calendar']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['current-balances']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-summary']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['account-balance']) })
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('unpayFailed'))),
  })

  const onPaid = (updated: PlannedTransaction) => {
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['planned']) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['transactions']) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['transfers']) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['current-balances']) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-summary']) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['account-balance']) })
    // The response proves the record exists only when it carries its id:
    // then the notice carries the ways onward - Undo, one tap unpaying for
    // real, and one tap opening the created transaction or transfer.
    // Otherwise it claims nothing beyond the marking.
    const created = updated.transfer_id != null
      ? { label: t('record.openTransfer'), path: `/transfers/${updated.transfer_id}` }
      : updated.transaction_id != null
        ? { label: t('record.openTransaction'), path: `/transactions/${updated.transaction_id}` }
        : null
    if (created !== null) {
      const toastId = `planned-paid-${updated.id}`
      const message = t(`paidToast${TYPE_SUFFIX[updated.type]}`, { name: updated.name })
      toast.success(
        <span className="flex items-center">
          <span>{message}</span>
          <ToastActions
            actions={[
              {
                label: undoLabel,
                onClick: () => {
                  toast.dismiss(toastId)
                  unpayMutation.mutate(updated)
                },
              },
              {
                label: created.label,
                onClick: () => {
                  toast.dismiss(toastId)
                  navigate(created.path)
                },
              },
            ]}
          />
        </span>,
        { duration: 5000, id: toastId },
      )
    } else {
      toast.success(t(`markedPaidToast${TYPE_SUFFIX[updated.type]}`))
    }
  }
  // The failure fallback names the action the way the row's own button
  // does.
  const onPayFailed = (error: unknown, type: PlannedTransaction['type']) =>
    toast.error(getApiErrorMessage(error, t(`payFailed${TYPE_SUFFIX[type]}`)))
  // The mutation's own onError already toasted; the null only tells the
  // host that nothing changed - the same contract as the status changes.
  const unpay = async (p: PlannedTransaction): Promise<PlannedTransaction | null> => {
    try {
      return await unpayMutation.mutateAsync(p)
    } catch {
      return null
    }
  }
  return { onPaid, onPayFailed, unpay, isUnpaying: unpayMutation.isPending }
}

/** The status changes a host can offer on a planned item: pay, unpay, skip
 *  and restore. Each call resolves to the updated item, or to null after
 *  the error toast, so a host never wraps them in its own try/catch and
 *  never sees a rejection. */
export function usePlannedPayment() {
  const { t } = useTranslation('planned')
  const { workspace } = useWorkspace()
  const queryClient = useQueryClient()
  const { onPaid, onPayFailed, unpay, isUnpaying } = usePaidEffects()

  const markPaidMutation = useMutation({
    // No overrides: paying as planned (the planned date and amount) is the
    // server-side default, so no client-side date computation runs here.
    mutationFn: (p: PlannedTransaction) => plannedTransactionsApi.execute(p.id),
    onSuccess: onPaid,
    onError: (error, p) => onPayFailed(error, p.type),
  })

  // Skip is a full-replace update: the server rewrites the whole row from
  // the payload, so every stored field is echoed and only the status
  // differs. The row stays in the list.
  const skipMutation = useMutation({
    mutationFn: (p: PlannedTransaction) =>
      plannedTransactionsApi.update(p.id, {
        name: p.name,
        amount: p.amount,
        type: p.type,
        account_id: p.account_id,
        currency_code: p.currency_code,
        category_id: p.category_id,
        to_account_id: p.to_account_id,
        counterparty: p.counterparty,
        planned_date: p.planned_date,
        status: 'cancelled',
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['planned']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-summary']) })
      toast.success(t('skippedToast'))
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('skipFailed'))),
  })

  // Restore owns a dedicated endpoint: it flips only the status back to
  // pending, so it no longer re-sends the whole row the way skip must.
  const restoreMutation = useMutation({
    mutationFn: (p: PlannedTransaction) => plannedTransactionsApi.restore(p.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['planned']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-summary']) })
      toast.success(t('restoredToast'))
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('restoreFailed'))),
  })

  // The mutation's own onError already toasted; the null only tells the
  // host that nothing changed.
  const settle = async (
    mutation: { mutateAsync: (p: PlannedTransaction) => Promise<PlannedTransaction> },
    p: PlannedTransaction,
  ): Promise<PlannedTransaction | null> => {
    try {
      return await mutation.mutateAsync(p)
    } catch {
      return null
    }
  }

  return {
    markPaid: (p: PlannedTransaction) => settle(markPaidMutation, p),
    skip: (p: PlannedTransaction) => settle(skipMutation, p),
    restore: (p: PlannedTransaction) => settle(restoreMutation, p),
    unpay: (p: PlannedTransaction) => unpay(p),
    isPending:
      markPaidMutation.isPending ||
      skipMutation.isPending ||
      restoreMutation.isPending ||
      isUnpaying,
  }
}

/** State, validation and the save of the "Paid differently" form: the
 *  amount, date, account and category the payment books instead of the
 *  plan's own values, plus the received amount of a transfer to an account
 *  in another currency. Seeded from the item, and again whenever a host
 *  re-targets a still-mounted form to another item. `submit` resolves true
 *  once the save succeeded (its cache invalidation is issued by then); a
 *  validation failure shows the errors and focuses the amount field
 *  instead of sending anything. */
export function usePayPlannedForm(planned: PlannedTransaction) {
  const { t } = useTranslation('planned')
  const { t: tCommon } = useTranslation('common')
  const { onPaid, onPayFailed } = usePaidEffects()
  const { data: accounts = [] } = useAccounts(false)
  const amountRef = useRef<HTMLInputElement>(null)
  const receivedRef = useRef<HTMLInputElement>(null)

  const [seededId, setSeededId] = useState(planned.id)
  const [amount, setAmount] = useState(planned.amount)
  // Paying early books today, like the one-tap "Mark as paid" on the server.
  const today = todayIsoDate()
  const defaultDate = planned.planned_date < today ? planned.planned_date : today
  const [date, setDate] = useState(defaultDate)
  const [accountId, setAccountId] = useState<number | null>(planned.account_id)
  const [categoryId, setCategoryId] = useState<number | null>(planned.category_id)
  const [receivedAmount, setReceivedAmount] = useState('')
  const [amountTouched, setAmountTouched] = useState(false)
  const [showAllErrors, setShowAllErrors] = useState(false)

  // Session render-adjust: a re-target re-seeds every field and the error
  // latches from the new item. Each write lands on state that disproves the
  // guard, so it terminates by construction.
  if (seededId !== planned.id) {
    setSeededId(planned.id)
    setAmount(planned.amount)
    setDate(defaultDate)
    setAccountId(planned.account_id)
    setCategoryId(planned.category_id)
    setReceivedAmount('')
    setAmountTouched(false)
    setShowAllErrors(false)
  }

  // The payment books in the picked account's currency - the backend
  // derives a transaction's currency from its account - and in the plan's
  // own when no account rides along. The picker stays locked either way:
  // the execute input has no currency override, only the code shown
  // follows the account.
  const currencyCode =
    accountId !== null
      ? (accounts.find((a) => a.id === accountId)?.currency_code ?? planned.currency_code)
      : planned.currency_code

  // Picking the "No account" sentinel (offered only for an account-less
  // plan) books the plan's own account-less state, so the currency falls
  // back to the plan's through the same derivation.
  const handleAccountChange = (value: number) => {
    const nextId = resolveAccountId(value)
    const nextCode = accounts.find((a) => a.id === nextId)?.currency_code ?? planned.currency_code
    setAccountId(nextId)
    // The typed figure is money of the previous currency. The plan's own
    // currency brings the planned amount back; any other one starts empty,
    // because only the person paying knows what the bank took.
    if (nextCode !== currencyCode) {
      setAmount(nextCode === planned.currency_code ? planned.amount : '')
      setAmountTouched(false)
    }
  }

  // Raw validation on every render. The amount is shown exactly as the wire
  // string and normalized only at the submit seam; the date needs no rule:
  // the picker's input is read-only and always holds a whole calendar date.
  const normAmount = normalizeAmountInput(amount)
  let amountError: string | undefined
  if (!amount) amountError = t('form.amountRequired')
  else if (normAmount === null) amountError = tCommon('validation.amountInvalid')

  // Two accounts in different currencies: nobody can know the rate before
  // the day, so the received amount starts empty and is required.
  const receivedCode = planned.type === 'transfer' && planned.to_currency_code !== currencyCode ? planned.to_currency_code : null
  const normReceived = receivedCode === null ? null : normalizeAmountInput(receivedAmount)
  let receivedError: string | undefined
  if (receivedCode !== null && !receivedAmount) receivedError = t('form.amountRequired')
  else if (receivedCode !== null && normReceived === null) receivedError = tCommon('validation.amountInvalid')

  // Display timing: an error stays hidden until the field's first invalid
  // blur or a failed submit, then tracks every keystroke.
  const errors = {
    amount: amountTouched || showAllErrors ? amountError : undefined,
    received: showAllErrors ? receivedError : undefined,
  }

  const mutation = useMutation({
    // The normalized amount rides the mutate() argument: nothing at submit
    // time derives from render state but this input. Every key is always
    // sent; an omitted key would mean "as planned" server-side.
    mutationFn: (input: PlannedExecuteInput) => plannedTransactionsApi.execute(planned.id, input),
    onSuccess: onPaid,
    onError: (error) => onPayFailed(error, planned.type),
  })

  const submit = async (): Promise<boolean> => {
    if (amountError !== undefined || normAmount === null) {
      setShowAllErrors(true)
      amountRef.current?.focus()
      return false
    }
    if (receivedError !== undefined) {
      setShowAllErrors(true)
      receivedRef.current?.focus()
      return false
    }
    try {
      await mutation.mutateAsync({ payment_date: date, amount: normAmount, account_id: accountId, category_id: categoryId, ...(normReceived !== null ? { to_amount: normReceived } : {}) })
      return true
    } catch {
      // The mutation's onError already toasted.
      return false
    }
  }

  // Dirty means "differs from what the seeding wrote", which is exactly the
  // item's own values, so the compare needs no snapshot state.
  const isDirty =
    amount !== planned.amount ||
    date !== defaultDate ||
    accountId !== planned.account_id ||
    categoryId !== planned.category_id ||
    receivedAmount !== ''

  const onAmountBlur = () => {
    // Latches only on an invalid blur: a pristine field that merely loses
    // focus must not greet the user with an error.
    if (amountError !== undefined) setAmountTouched(true)
  }

  return {
    amount,
    setAmount,
    date,
    setDate,
    accountId,
    categoryId,
    setCategoryId,
    currencyCode,
    handleAccountChange,
    errors,
    submit,
    isSaving: mutation.isPending,
    isDirty,
    amountRef,
    receivedRef,
    receivedAmount,
    setReceivedAmount,
    receivedCode,
    onAmountBlur,
  }
}
