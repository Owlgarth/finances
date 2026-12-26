import { useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { plannedTransactionsApi } from '../api/client'
import type { Account, CatalogCurrency, PlannedTransaction } from '../types'
import { useAccounts, useBudgets, useEnabledCurrencies, useWorkspaceCategories } from './useDomain'
import { wsKey } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { getApiErrorMessage } from '../utils/errors'
import { normalizeAmountInput } from '../utils/amountInput'
import { todayIsoDate } from '../utils/dates'
import { resolveAccountId } from '../utils/accountSelect'
import { NO_CATEGORY } from '../utils/categorySelect'
import { EMPTY_SIDE, missingSide, sameSide, sideOf, sidePayload, type TransferSide } from '../utils/transferSide'
import { useAccountOptions } from '../components/accounts/accountOptions'
import { recordGlyph } from '../components/common/IconColorPicker'
import type { SelectOption } from '../components/common/Select'

/** Field-keyed validation errors. Display-only: they never gate submit -
 *  submit() runs the same checks and sends nothing while one stands. Key
 *  order mirrors the fields' visual order, so the first entry is also the
 *  first invalid field. */
export interface PlannedFormErrors {
  name?: string
  amount?: string
  currencyCode?: string
  /** What a transfer still lacks: its account, its destination or the person's name. */
  side?: NonNullable<ReturnType<typeof missingSide>>
}

/** A Select option with a plain-text label. */
export interface PlannedFieldOption<T extends string | number> {
  value: T
  label: string
  /** A second value on the right of the label (an account's balance);
   *  absent on rows that have none. */
  secondary?: ReactNode
  /** Glyph rendered before the label (a record's icon); nothing renders
   *  when absent. The label stays a plain string, so Select's search and
   *  type-ahead keep matching the text alone. */
  leading?: ReactNode
}

/** The stored values of a planned row that may be missing from the active lists
 *  (an account or a category archived since the row was saved). */
export type PlannedStoredValues = Pick<PlannedTransaction, 'account_id' | 'account_name' | 'category' | 'currency_code'>

/** How a planned item's account, currency and category choices are
 *  labelled - one source for the create form and the record's editors. */
export interface PlannedFieldOptions {
  /** The shared account option list (kind icon, plain name, balance
   *  secondary, the currency's default account first, the no-account
   *  sentinel last) - preceded by the stored account when no active
   *  account has its id. */
  accountOptions: SelectOption<number>[]
  /** Every shown enabled currency, in stored order (the workspace's primary
   *  first) - the currency picker's raw rows. A hidden currency that is
   *  the stored or current pick stays in the list. */
  currencies: CatalogCurrency[]
  /** The no-category sentinel first, then every active category of the
   *  workspace, each with its stored glyph leading - preceded by the
   *  stored category (with its own glyph) when no active category has
   *  its id. */
  categoryOptions: PlannedFieldOption<number>[]
  /** True when the workspace has more than one active budget. */
  multiBudget: boolean
}

/** The option lists of a planned item's account, currency and category
 *  pickers. Without `stored` they are the active lists; with it, an account
 *  or a category the active lists no longer hold (archived since the row was
 *  saved) is added back under its stored name, so the picker keeps showing
 *  the row's own value instead of reading as an emptied field. A stored
 *  account is the one option whose label spells the currency out,
 *  "Name (CODE)" (the bare name with no code or no name): unlike an
 *  active account it has no kind icon or balance to show, so the label
 *  carries the code itself. The
 *  server still rejects a save that names an archived one, so the user
 *  has to pick another before the save goes through. `currency` is the
 *  form's currency: the account hook floats that currency's
 *  default-flagged account to the top of the list when one exists
 *  (record editors pass none and keep the backend order). */
export function usePlannedFieldOptions(stored?: PlannedStoredValues, currency?: string): PlannedFieldOptions {
  const { t } = useTranslation('planned')
  const { data: accounts = [] } = useAccounts(false)
  const { data: budgets = [] } = useBudgets(false)
  const { data: categories = [] } = useWorkspaceCategories(false)
  const { data: currencies = [] } = useEnabledCurrencies()
  // Hidden currencies drop out of the picker's option list; the row's own
  // currency stays even when hidden (an edited or copied row keeps its
  // value offered - the stored code for the record editors, the form's
  // current pick for the create form). With both absent nothing is kept.
  const currentCode = currency ?? stored?.currency_code ?? null
  const shownCurrencies = currencies.filter((c) => !c.is_hidden || c.code === currentCode)

  // One shared account option builder (components/accounts/accountOptions):
  // kind icon leading, plain name, balance secondary with the currency code
  // only in multi-currency workspaces, the form currency's default account
  // first, and the no-account sentinel last. The stored account the active
  // list no longer holds still heads the list (below), so an edited row
  // keeps its own value visible.
  const { options: activeAccountOptions } = useAccountOptions({
    currency,
    includeNone: true,
    noneLabel: t('noAccount'),
    noneHint: t('noAccountHint'),
  })

  // The budget suffix only earns its width when there is more than one
  // budget to tell the categories apart by. One label expression serves the
  // active categories and a stored one.
  const multiBudget = budgets.length > 1
  const budgetNameById = new Map(budgets.map((b) => [b.id, b.name]))
  const categoryLabel = (name: string, budgetId: number) => {
    const budgetName = budgetNameById.get(budgetId)
    return multiBudget && budgetName !== undefined ? `${name} (${budgetName})` : name
  }

  // The stored side. While a reference list is still loading, its stored
  // entry is present for every row; it leaves on its own when the list lands
  // holding that id, and a list never holds two entries for one id. A
  // stored account or a stored category sits ahead of its list's active
  // entries (the account's no-account sentinel comes last, inside the
  // shared hook). A stored account has no kind icon or balance to show,
  // so its label spells the currency out, "Name (CODE)" - the one option
  // whose label carries the code; with an empty code or an empty name it
  // is the bare name.
  const storedAccountId = stored?.account_id ?? null
  const storedAccountName = stored?.account_name ?? null
  const storedCurrencyCode = stored?.currency_code ?? ''
  const storedCategory = stored?.category ?? null
  const storedAccount =
    storedAccountId !== null && storedAccountName !== null && !accounts.some((a) => a.id === storedAccountId)
      ? {
          value: storedAccountId,
          label: storedAccountName && storedCurrencyCode ? `${storedAccountName} (${storedCurrencyCode})` : storedAccountName,
        }
      : null
  const storedCategoryOption =
    storedCategory !== null && !categories.some((c) => c.id === storedCategory.id)
      ? {
          value: storedCategory.id,
          label: categoryLabel(storedCategory.name, storedCategory.budget_id),
          // The stored row may carry no appearance keys on the wire;
          // normalize to null so a category without an icon renders none.
          leading: recordGlyph({ icon: storedCategory.icon ?? null, color: storedCategory.color ?? null }),
        }
      : null

  return {
    // The no-account sentinel lives inside the shared account hook (value
    // NO_ACCOUNT, always last); the category sentinel's label translates
    // here and its value is the numeric constant that must never change
    // (see NO_CATEGORY).
    accountOptions: [
      ...(storedAccount ? [storedAccount] : []),
      ...activeAccountOptions,
    ],
    currencies: shownCurrencies,
    categoryOptions: [
      { value: NO_CATEGORY, label: t('form.uncategorized') },
      ...(storedCategoryOption ? [storedCategoryOption] : []),
      ...categories.map((c) => ({ value: c.id, label: categoryLabel(c.name, c.budget_id), leading: recordGlyph(c) })),
    ],
    multiBudget,
  }
}

interface Options {
  /** False until the host's seed has resolved: the session seeding below
   *  runs only while open, so a host passes false until its copy source has
   *  loaded and the form seeds exactly once with the final source. */
  open: boolean
  /** Copy mode: prefill every field from this planned transaction except
   *  the date (today instead) and save as a NEW pending one. */
  copyFrom?: PlannedTransaction | null
  /** Create-mode starting account (the page's active account filter):
   *  seeds the account and its currency. Null (the default) starts from
   *  the default-flagged account of the form's currency, else the single
   *  account. Ignored in copy mode - a copy seeds from its source. */
  initialAccountId?: number | null
  /** Create-mode starting date (the calendar's add affordance): seeds the
   *  date instead of today. Null (the default) keeps today. Ignored in
   *  copy mode - a copy always starts today. */
  initialDate?: string | null
}

/** The default-flagged account for a currency code - the account the
 *  currency's option list floats to the top. Null when no code is given or
 *  no account is flagged for it. */
const defaultAccountForCurrency = (accounts: Account[], code: string | null | undefined): Account | null => {
  if (!code) return null
  const upper = code.toUpperCase()
  return accounts.find((a) => a.is_default_for_currency && a.currency_code.toUpperCase() === upper) ?? null
}

/** The create-mode starting account and its currency: the page's account
 *  filter first, else the default-flagged account of the currency, else
 *  the single account. The currency follows the picked account (the
 *  backend rejects a plan whose currency differs from its account's);
 *  account-less plans start in the primary currency. */
const createSeed = (
  accounts: Account[],
  primaryCode: string | null,
  initialAccountId: number | null,
): { accountId: number | null; currencyCode: string | null } => {
  const accountId =
    initialAccountId ??
    defaultAccountForCurrency(accounts, primaryCode)?.id ??
    (accounts.length === 1 ? accounts[0].id : null)
  const picked = accountId !== null ? (accounts.find((a) => a.id === accountId) ?? null) : null
  return { accountId, currencyCode: picked ? picked.currency_code : primaryCode }
}

/** Every value a user can edit, as the isDirty baseline records it. */
interface SeedSnapshot {
  type: PlannedTransaction['type']
  name: string
  amount: string
  accountId: number | null
  currencyCode: string | null
  categoryId: number | null
  plannedDate: string
  side: TransferSide
}

/**
 * Form state machine for creating a planned transaction, plain or as a copy
 * of an existing one, split from its original host so a page and a panel
 * can host the same form inline. Owns the field state and its session
 * seeding render-adjust (copy prefill; the create defaults: the page's
 * account filter, the currency's default-flagged account, else the single
 * account, over the primary currency), the idempotency key, validation and
 * the create mutation. The HOST owns all DOM, shows the field errors inline
 * and leaves after submit() resolves ok.
 */
export function usePlannedForm({ open, copyFrom = null, initialAccountId = null, initialDate = null }: Options) {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('planned')
  const { t: tCommon } = useTranslation('common')
  const queryClient = useQueryClient()
  const { data: accounts = [] } = useAccounts(false)
  const { data: currencies = [] } = useEnabledCurrencies()

  const [type, setType] = useState<PlannedTransaction['type']>('expense')
  const [name, setName] = useState('')
  const [amount, setAmount] = useState('')
  const [accountId, setAccountId] = useState<number | null>(null)
  const [currencyCode, setCurrencyCode] = useState<string | null>(null)
  const [categoryId, setCategoryId] = useState<number | null>(null)
  const [plannedDate, setPlannedDate] = useState(todayIsoDate())
  const [side, setSide] = useState<TransferSide>(EMPTY_SIDE)
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null)

  // Session tracker for the render-adjust below: the open flip or a
  // mid-open source swap starts a new seeding session. The sentinel
  // initializer (closed, no mode, no source) can never match a real
  // session, so the first open always seeds. The source is identified by
  // id, not by object identity: a refetch of the detail entry (the poll
  // that waits for a paid item's transaction link) hands down a new object
  // for the same row, and that must not re-seed over typed edits. List
  // lengths are deliberately not session inputs - no re-seed on refetch
  // length changes; late-arriving reference data gets its own guarded
  // adjust below.
  const [session, setSession] = useState<{
    open: boolean
    mode: 'copy' | 'create' | 'none'
    sourceId: number | null
  }>({ open: false, mode: 'none', sourceId: null })
  // Reference-list lengths the create-mode seeding last saw.
  const [seededLens, setSeededLens] = useState({ a: accounts.length, c: currencies.length })
  // Submit-attempt counter, scoped to one session: hosts key their
  // show-every-error display and focus-first-invalid pass on it.
  const [submitCount, setSubmitCount] = useState(0)
  // Clean baseline for isDirty, captured on the render pass after a
  // seeding boundary (the committed values then are the seeded ones).
  const [seedSession, setSeedSession] = useState<typeof session | null>(null)
  const [seedSnapshot, setSeedSnapshot] = useState<SeedSnapshot | null>(null)

  const mode = copyFrom ? 'copy' : 'create'
  const sourceId = copyFrom?.id ?? null
  const seeding = open !== session.open || session.mode !== mode || session.sourceId !== sourceId
  if (seeding) setSession({ open, mode, sourceId })
  // Seeding runs during render: React discards this pass and re-runs with
  // the seeded state before anything commits.
  if (seeding && open) {
    if (copyFrom) {
      setType(copyFrom.type)
      setName(copyFrom.name)
      setAmount(copyFrom.amount)
      setAccountId(copyFrom.account_id)
      setCurrencyCode(copyFrom.currency_code)
      setCategoryId(copyFrom.category_id)
      setSide(sideOf(copyFrom))
      // A copy is a new item starting today, never the source's date.
      setPlannedDate(todayIsoDate())
      // A copy IS a create, so it carries a key - a double-click or
      // network-blip replay returns the original 201 instead of a duplicate.
      setIdempotencyKey(crypto.randomUUID())
    } else {
      setType('expense')
      setName('')
      setAmount('')
      // Starting account: the page's account filter > the currency's
      // default-flagged account > the single account (createSeed); the
      // account-less plan starts in the primary currency (the first
      // enabled one). Until the currencies query lands that is null and
      // the submit guard holds; the arrival adjust below re-applies the
      // same chain once the reference lists land.
      const seed = createSeed(accounts, currencies[0]?.code ?? null, initialAccountId)
      setAccountId(seed.accountId)
      setCurrencyCode(seed.currencyCode)
      setCategoryId(null)
      setSide(EMPTY_SIDE)
      setPlannedDate(initialDate ?? todayIsoDate())
      // Fresh key per session. Persists across submit retries within the
      // session - a double-click or network-blip replay returns the
      // original 201 instead of a duplicate.
      setIdempotencyKey(crypto.randomUUID())
    }
  }

  // Create-mode arrival adjust: apply the data-derived create defaults
  // (account-filter / currency-default / single-account prefill, primary
  // currency) when the reference lists' lengths change, only for fields
  // still at their seed values - a mid-edit refetch never clears typed
  // values. The clean baseline moves with the fill: a default the data
  // applied is not user work, so a cold open must not read as dirty once
  // the lists land.
  if (accounts.length !== seededLens.a || currencies.length !== seededLens.c) {
    setSeededLens({ a: accounts.length, c: currencies.length })
    if (open && !copyFrom && accountId === null) {
      const nextCurrency = currencyCode ?? currencies[0]?.code ?? null
      const seed = createSeed(accounts, nextCurrency, initialAccountId)
      setAccountId(seed.accountId)
      setCurrencyCode(seed.currencyCode)
      // The baseline follows only while both fields still sit at it: a
      // value the user chose stays user work.
      if (seedSnapshot !== null && accountId === seedSnapshot.accountId && currencyCode === seedSnapshot.currencyCode)
        setSeedSnapshot({ ...seedSnapshot, accountId: seed.accountId, currencyCode: seed.currencyCode })
    } else if (open && !copyFrom && currencyCode === null) {
      // A cold open with an explicit account filter seeds the account
      // before the accounts list arrives, so its currency could not be
      // derived at seed time and the locked currency select would sit on
      // its placeholder forever (submit then refuses on a missing
      // currency). Heal it here, once the list lands - and move the clean
      // baseline with it, so a never-touched cold open does not read as
      // dirty.
      const account = accounts.find((a) => a.id === accountId)
      if (account) {
        setCurrencyCode(account.currency_code)
        if (seedSnapshot !== null && currencyCode === seedSnapshot.currencyCode)
          setSeedSnapshot({ ...seedSnapshot, currencyCode: account.currency_code })
      }
    }
  }

  // Snapshot render-adjust: on the pass after a seeding boundary the
  // session state already holds the new session and the committed values
  // are the seeded ones - record them as the clean baseline, and zero the
  // per-session submit counter in the same commit so a fresh session starts
  // with clean display state. Loop-safe: the latch lands on the value it
  // compares.
  if (open && seedSession !== session) {
    setSeedSession(session)
    setSeedSnapshot({ type, name, amount, accountId, currencyCode, categoryId, plannedDate, side })
    setSubmitCount(0)
  }

  const isDirty =
    seedSnapshot !== null &&
    (type !== seedSnapshot.type ||
      name !== seedSnapshot.name ||
      amount !== seedSnapshot.amount ||
      accountId !== seedSnapshot.accountId ||
      currencyCode !== seedSnapshot.currencyCode ||
      categoryId !== seedSnapshot.categoryId ||
      plannedDate !== seedSnapshot.plannedDate ||
      !sameSide(side, seedSnapshot.side))

  const errors: PlannedFormErrors = {}
  if (!name.trim()) errors.name = t('form.nameRequired')
  if (!amount) errors.amount = t('form.amountRequired')
  else if (normalizeAmountInput(amount) === null) errors.amount = tCommon('validation.amountInvalid')
  // Only reachable before the currencies query lands on an account-less
  // create: a picked account sets the code, and a copy seeds it.
  if (!currencyCode) errors.currencyCode = t('form.currencyRequired')
  errors.side = missingSide(type, accountId, side) ?? undefined

  const mutation = useMutation({
    mutationFn: (normAmount: string) => {
      const payload = { name: name.trim(), amount: normAmount, type, account_id: accountId, currency_code: currencyCode, category_id: type === 'transfer' ? null : categoryId, ...sidePayload(type, side), planned_date: plannedDate }
      return plannedTransactionsApi.create(payload, { idempotencyKey: idempotencyKey ?? undefined })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['planned']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-summary']) })
      // The calendar's range windows aggregate planned rows in a separate
      // family (see useCalendar), so a create booked from /calendar
      // refetches them on return.
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['calendar']) })
      toast.success(t('form.added'))
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('form.saveFailed'))),
  })

  /** Runs the validation checks and the save - the checks are the form's
   *  submit gate, in the field errors' order; the field-keyed errors above
   *  are display-only. Resolves after the mutation's invalidation and toast
   *  have run; hosts await this and leave on ok. */
  const submit = async (): Promise<{ ok: boolean }> => {
    setSubmitCount((n) => n + 1)
    const normAmount = normalizeAmountInput(amount)
    if (!name.trim() || !amount || normAmount === null || !currencyCode || errors.side) return { ok: false }
    try {
      await mutation.mutateAsync(normAmount)
      return { ok: true }
    } catch {
      // The mutation's onError already toasted the API failure; the host
      // only needs the result.
      return { ok: false }
    }
  }

  // Picking an account locks the plan's currency to the account's (the
  // backend rejects a mismatch); picking "No account" keeps the current
  // currency - the typed amount is already in it.
  const handleAccountChange = (value: number) => {
    const id = resolveAccountId(value)
    setAccountId(id)
    if (id !== null) {
      const picked = accounts.find((a) => a.id === id)
      if (picked) setCurrencyCode(picked.currency_code)
    }
  }

  // Stable discriminator for the current seeding session: hosts key their
  // fields component on it, so a new session remounts the fields (local
  // error latches reset).
  const sessionKey = `${session.open ? 'o' : 'c'}-${session.mode}-${session.sourceId ?? 'new'}`

  return {
    type,
    setType,
    name,
    setName,
    amount,
    setAmount,
    plannedDate,
    setPlannedDate,
    accountId,
    handleAccountChange,
    currencyCode,
    setCurrencyCode,
    categoryId,
    setCategoryId,
    side,
    setSide,
    errors,
    submit,
    submitCount,
    isSaving: mutation.isPending,
    isDirty,
    sessionKey,
    // The copy source's stored account, category and currency code, for the
    // option lists; a create has none.
    stored: copyFrom
      ? {
          account_id: copyFrom.account_id,
          account_name: copyFrom.account_name,
          category: copyFrom.category,
          currency_code: copyFrom.currency_code,
        }
      : { account_id: null, account_name: null, category: null, currency_code: '' },
  }
}
