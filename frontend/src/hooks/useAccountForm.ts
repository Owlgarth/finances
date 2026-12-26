import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { accountsApi } from '../api/client'
import type { Account, AccountType } from '../types'
import { useAccounts, useEnabledCurrencies } from './useDomain'
import { wsKey } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { getApiErrorMessage } from '../utils/errors'
import { normalizeAmountInput } from '../utils/amountInput'

interface Options {
  /** False while the host is still loading the account an edit session
   *  needs: nothing seeds until the form opens. */
  open: boolean
  /** Edit mode: the account being edited - its presence IS the mode, and
   *  an account's own fields (currency, kind) are exactly what edit locks.
   *  Null (or absent) seeds the create placeholders. */
  account?: Account | null
}

/** Messages by field, already translated. */
export interface AccountFormErrors {
  name?: string
  currency?: string
  openingBalance?: string
}

const NO_ERRORS: AccountFormErrors = {}

/** Seed snapshot for isDirty: every field a save sends, captured at the
 *  seeding boundary. The starting-balance reveal is deliberately absent -
 *  exposing the edit field is presentation, not user work worth a
 *  confirm. */
interface SeedSnapshot {
  name: string
  type: AccountType
  currencyCode: string | null
  openingBalance: string
  isDefault: boolean
  icon: string | null
  color: string | null
  note: string
  excludeFromTotals: boolean
}

/**
 * Form state machine for creating or editing an account, split from its
 * original modal host so a page and a side panel can host the same form.
 * Owns the field state and its session seeding render-adjust (the edit
 * prefill, the create placeholders), the currency resolution derivations
 * (a single-currency create shows the code as text; the first account in
 * a currency is the default on its own), validation and the save mutation
 * (its invalidations and toasts). The HOST owns all DOM and closes after
 * submit() resolves ok.
 */
export function useAccountForm({ open, account = null }: Options) {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('accounts')
  const { t: tCommon } = useTranslation('common')
  const queryClient = useQueryClient()
  const isEdit = account !== null
  // Active accounts only: the backend counts a currency's first account
  // among active rows when it hands out the automatic default, so the
  // form's own "will be the default" claim reads the same list.
  const { data: accounts = [] } = useAccounts()
  const { data: currencies = [] } = useEnabledCurrencies()

  const [name, setName] = useState('')
  const [type, setType] = useState<AccountType>('bank')
  const [currencyCode, setCurrencyCode] = useState<string | null>(null)
  const [openingBalance, setOpeningBalance] = useState('0')
  const [isDefault, setIsDefault] = useState(false)
  // The starting-balance reveal is per-session state: a reopened edit
  // form presents the collapsed link again, never the exposed field.
  const [showOpeningBalance, setShowOpeningBalance] = useState(false)
  const [icon, setIcon] = useState<string | null>(null)
  const [color, setColor] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [excludeFromTotals, setExcludeFromTotals] = useState(false)
  // Submits refused by validation in this session: above zero the errors
  // show, and each new one moves focus to the first field in error.
  const [failedSubmits, setFailedSubmits] = useState(0)

  // Session tracker for the render-adjust below: the open flip or a
  // mid-open source swap starts a new seeding session. The source is
  // tracked by ID, never by object identity: the open edit session's row
  // refetches while the form is open (every ['accounts'] invalidation
  // lands a new object for the same id), and a new object for the SAME
  // account must not re-seed over the user's unsaved edits. The sentinel
  // initializer (closed, no source) can never match a real session, so
  // the first open always seeds.
  const [session, setSession] = useState<{ open: boolean; sourceId: number | null }>({
    open: false,
    sourceId: null,
  })
  // Seed snapshot for isDirty: captured on the kept render after the
  // seeding boundary (values then equal what the seeding pass wrote). Any
  // later difference from the snapshot is user work worth confirming
  // against. Declared above the adjust that writes it.
  const [seedSession, setSeedSession] = useState<typeof session | null>(null)
  const [seedSnapshot, setSeedSnapshot] = useState<SeedSnapshot | null>(null)

  const sourceId = account?.id ?? null
  const seeding = open !== session.open || session.sourceId !== sourceId
  if (seeding) setSession({ open, sourceId })
  if (seeding && open) {
    // Each mode seeds from its own source, so a stale seed of the other
    // mode can never prefill the form.
    if (account) {
      setName(account.name)
      setType(account.type)
      setOpeningBalance(account.opening_balance)
      setIsDefault(account.is_default_for_currency)
      setIcon(account.icon)
      setColor(account.color)
      setNote(account.note ?? '')
      setExcludeFromTotals(account.exclude_from_totals)
    } else {
      setName('')
      setType('bank')
      setCurrencyCode(null)
      setOpeningBalance('0')
      setIsDefault(false)
      setIcon(null)
      setColor(null)
      setNote('')
      setExcludeFromTotals(false)
    }
    setShowOpeningBalance(false)
    setFailedSubmits(0)
  }

  // Snapshot render-adjust: on the pass after the seeding boundary the
  // session state already holds the new session and the committed field
  // values are the seeded ones - record them as the clean baseline.
  // Loop-safe by construction: the latch lands on the value it compares.
  if (open && seedSession !== session) {
    setSeedSession(session)
    setSeedSnapshot({
      name,
      type,
      currencyCode,
      openingBalance,
      isDefault,
      icon,
      color,
      note,
      excludeFromTotals,
    })
  }

  const isDirty =
    open &&
    seedSnapshot !== null &&
    (name !== seedSnapshot.name ||
      type !== seedSnapshot.type ||
      currencyCode !== seedSnapshot.currencyCode ||
      openingBalance !== seedSnapshot.openingBalance ||
      isDefault !== seedSnapshot.isDefault ||
      icon !== seedSnapshot.icon ||
      color !== seedSnapshot.color ||
      note !== seedSnapshot.note ||
      excludeFromTotals !== seedSnapshot.excludeFromTotals)

  // Currency resolution: with exactly one shown currency there is no
  // picker - the code shows as text and the pick seeds from it. Hidden
  // currencies are out for a new account; editing never changes an
  // account's currency, so no keep-own-value arm is needed here. The
  // create effective code derives per render from the raw pick falling
  // back to the single currency, so reference data that lands after the
  // seed needs no arrival adjust.
  const shownCurrencies = currencies.filter((c) => !c.is_hidden)
  const singleCurrency = shownCurrencies.length === 1 ? shownCurrencies[0].code : null
  const storedCurrency = account !== null ? account.currency_code : null
  const effectiveCurrency = isEdit ? storedCurrency : (currencyCode ?? singleCurrency)
  // First account in its currency: the backend makes it the currency's
  // default on its own, so the form says so instead of offering the switch.
  const isFirstInCurrency =
    !isEdit && effectiveCurrency !== null && !accounts.some((a) => a.currency_code === effectiveCurrency)
  const defaultCode = isEdit ? storedCurrency : effectiveCurrency
  // A currency always keeps a default, so the current one is changed by
  // choosing another account, never by switching it off here. An archived
  // account cannot be the default at all.
  const isCurrentDefault = account !== null && account.is_default_for_currency
  const canChooseDefault = !isFirstInCurrency && !isCurrentDefault && !(account?.is_archived ?? false)

  const mutation = useMutation({
    mutationFn: (normOpeningBalance: string) => {
      if (account !== null) {
        return accountsApi.update(account.id, {
          name: name.trim(),
          type,
          opening_balance: normOpeningBalance,
          is_default_for_currency: isDefault,
          icon,
          color,
          note: note.trim() || null,
          exclude_from_totals: excludeFromTotals,
        })
      }
      return accountsApi.create({
        name: name.trim(),
        type,
        currency_code: effectiveCurrency!,
        opening_balance: normOpeningBalance,
        // The first-account-in-currency case sends false on purpose: the
        // backend assigns the automatic default regardless, and a switch
        // the user never saw must not force the flag.
        is_default_for_currency: isDefault,
        icon,
        color,
        note: note.trim() || null,
        exclude_from_totals: excludeFromTotals,
      })
    },
    onSuccess: () => {
      // The detail read (same family prefix) refetches for free; the
      // sidebar, Home and every account picker read the same ['accounts']
      // entries.
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['accounts']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['current-balances']) })
      // Leaving an account out changes every total and budget at once.
      if (account !== null && account.exclude_from_totals !== excludeFromTotals) {
        queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, []) })
      }
      toast.success(isEdit ? t('toast.updated') : t('toast.created'))
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('toast.saveFailed'))),
  })

  // The opening balance may be left empty (the empty payload is sent
  // as-is); a typed value must parse in the active number style.
  const normOpeningBalance = openingBalance === '' ? '' : normalizeAmountInput(openingBalance)
  const allErrors: AccountFormErrors = {
    ...(name.trim() ? {} : { name: t('validation.nameRequired') }),
    ...(isEdit || effectiveCurrency ? {} : { currency: t('validation.currencyRequired') }),
    ...(normOpeningBalance === null ? { openingBalance: tCommon('validation.amountInvalid') } : {}),
  }

  /** Runs the validation gates and the save. Resolves after the mutation's
   *  invalidations and toasts have run; hosts await this and close on ok.
   *  ok is false when a gate failed (no request is sent; `errors` carries
   *  the messages from then on) or the request failed (the mutation's
   *  onError already toasted). */
  const submit = async (): Promise<{ ok: boolean }> => {
    if (normOpeningBalance === null || Object.keys(allErrors).length > 0) {
      setFailedSubmits((count) => count + 1)
      return { ok: false }
    }
    try {
      await mutation.mutateAsync(normOpeningBalance)
      return { ok: true }
    } catch {
      // The mutation's onError already toasted the API failure; the host
      // only needs the result.
      return { ok: false }
    }
  }

  const setIconColor = (next: { icon: string | null; color: string | null }) => {
    setIcon(next.icon)
    setColor(next.color)
  }

  // Stable discriminator for the current seeding session: the fields
  // component re-arms its per-session display state when it changes.
  const sessionKey = `${session.open ? 'o' : 'c'}-${session.sourceId ?? 'new'}`

  return {
    isEdit,
    name,
    setName,
    type,
    setType,
    currencyCode,
    setCurrencyCode,
    openingBalance,
    setOpeningBalance,
    isDefault,
    setIsDefault,
    showOpeningBalance,
    setShowOpeningBalance,
    icon,
    color,
    setIconColor,
    note,
    setNote,
    excludeFromTotals,
    setExcludeFromTotals,
    // Derived currency resolution and option lists
    shownCurrencies,
    effectiveCurrency,
    isFirstInCurrency,
    defaultCode,
    isCurrentDefault,
    canChooseDefault,
    // Submit path. Errors stay quiet until a submit fails, then follow the
    // fields as the user corrects them.
    submit,
    errors: failedSubmits > 0 ? allErrors : NO_ERRORS,
    failedSubmits,
    isSaving: mutation.isPending,
    // Session lifecycle
    isDirty,
    sessionKey,
  }
}
