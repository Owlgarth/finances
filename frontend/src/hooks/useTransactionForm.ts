import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { budgetsApi, receiptsApi, transactionsApi } from '../api/client'
import type {
  Account,
  FrequentDescriptionItem,
  Transaction,
  TransactionType,
} from '../types'
import { useAccounts, useBudgets, useCurrentBalances, useEnabledCurrencies, useMultiCurrency, useWorkspaceCategories } from './useDomain'
import { wsKey } from '../api/queryKeys'
import { invalidateReceipts } from './useReceipts'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { getApiErrorMessage } from '../utils/errors'
import { normalizeAmountInput } from '../utils/amountInput'
import { todayIsoDate } from '../utils/dates'
import { balanceSecondary } from '../utils/accountBalance'
import { NO_ACCOUNT } from '../utils/accountSelect'
import { NO_CATEGORY } from '../utils/categorySelect'
import { formatAmount } from '../utils/format'
import { hasInvalidNumber, itemFallbackName, rowsToItems, splitBalance } from '../utils/transactionItems'
import { type FormDraftController, type NewFormDraftValues } from '../utils/formDraft'
import { recordGlyph } from '../components/common/IconColorPicker'
import { useAccountOptions } from '../components/accounts/accountOptions'
import type { Row } from '../components/transactions/TransactionItemsList'

/**
 * Form state machine for creating or copying a transaction, shared by
 * every form host (the /new page, the transactions list's create panel,
 * the list's add row). Owns the field state and its session seeding
 * (render-adjust), the derived option lists, validation, and the save
 * mutation. The HOST owns all DOM: focus effects and the submit-button
 * markup - the hook takes mode discriminators in and returns values,
 * setters, derivations, and a submit() the host awaits and closes on.
 */
/** Create-mode seed for the form hook: one optional entry per field, typed
 *  like the hook's own state. `undefined` leaves the plain-create default in
 *  place; a defined value, null included, replaces it. */
export interface TransactionFormInitialValues {
  date?: string
  description?: string
  type?: TransactionType
  amount?: string
  accountId?: number | null
  currencyCode?: string | null
  budgetId?: number | null
  categoryId?: number | null
  note?: string
  rows?: Row[]
  otherCurrency?: boolean
  originalAmount?: string
  originalCurrencyCode?: string | null
  originalAccountId?: number | null
}

export interface UseTransactionFormOptions {
  open: boolean
  /** Copy mode: prefill every field from this transaction except the date
      (today instead) and save as a NEW transaction. */
  copyFrom?: Transaction | null
  /** Create-mode seed: values that replace the plain-create defaults when the
   *  form seeds. Read only on a seeding pass (the open flip, a mode swap, or a
   *  reseedNonce bump) - a changed object alone never re-seeds, so typed edits
   *  survive. An undefined field keeps its default. Ignored unless create mode
   *  (no copyFrom). */
  initialValues?: TransactionFormInitialValues | null
  /** Create-mode save target: submit() saves through the receipt confirm
   *  endpoint instead of the plain create. The server attaches the stored
   *  photo itself, so the form uploads nothing. Ignored unless create mode.
   *  remainderCategoryId recategorizes the server's remainder row; null or
   *  omitted leaves it on the transaction's category. */
  saveAsReceipt?: { receiptId: number; remainderCategoryId?: number | null } | null
  /** Create-mode starting account (the page's account filter): seeds the
   *  account and its currency. Null (the default, the modal's behavior)
   *  starts from the default account of the form's currency instead, else
   *  No account. Ignored unless create mode (no copyFrom). */
  initialAccountId?: number | null
  /** Create-mode starting date (the /new page's ?date= seed): seeds the
   *  date instead of today, ahead of a restored draft's date - explicit
   *  URL params beat the draft, the way ?type= does. Null (the default,
   *  the modal's behavior) keeps today. Ignored unless create mode - a
   *  copy always starts today. */
  initialDate?: string | null
  /** Create-mode starting type (the /new page's ?type= seed): seeds the
   *  type segmented control. Undefined (the default, the modal's behavior)
   *  starts on expense. Ignored unless create mode - copy seeds the type
   *  from the source transaction. */
  initialType?: TransactionType
  /** Validation toasts are this hook's submit gate: same checks, same
   *  messages, fired from submit(). Default true (the modal's behavior).
   *  Pass false when the host surfaces validation inline instead - the
   *  gates still run and submit still refuses, only the toasts go. */
  validationToasts?: boolean
  /** Lifted amount/date rows (the /new shared rows): explicit values win
   *  downward, internal writes report upward. Omitted (the modal) keeps
   *  the internal state authoritative. */
  shared?: TransactionFormShared
  /** /new draft persistence. When provided, the user-action setters
   *  schedule a debounced localStorage write through the controller, and
   *  `values` (the draft restored at mount; null when none/expired) seeds
   *  the create-mode defaults ahead of the plain-create derivation -
   *  threading through the same seams as initialAccountId/initialType so
   *  the late-list-arrival adjust respects or validates them. Undefined
   *  (the default) keeps every other host draft-free. */
  draft?: {
    controller: FormDraftController
    values: NewFormDraftValues | null
  } | null
  /** Bump to force a fresh create-mode re-seed without a remount (the /new
   *  draft notice's Discard). Default 0 = never re-seeds. */
  reseedNonce?: number
}

/** Controlled-override seam for a host that lifts the amount/date rows
 *  above the form (the /new shared rows). Internal state stays
 *  authoritative when no override is passed - the modal passes nothing.
 *  Explicit values win downward; internal writes (seeding) report upward
 *  synchronously, so the lifted value and internal state never diverge. */
export interface TransactionFormShared {
  amount: string
  onAmountChange: (value: string) => void
  date: string
  onDateChange: (value: string) => void
}

/** Field keys for display-only inline validation errors, derived 1:1 from
 *  the submit-gate toast validations: descriptionRequired, amountRequired,
 *  amountInvalid (amount and the optional originalAmount),
 *  adjustmentNeedsAccount, chooseCurrency. */
export type TransactionFormField = 'description' | 'amount' | 'originalAmount' | 'accountId' | 'currencyCode'

/** One translated message per failing field. Display-only - never a gate. */
export type TransactionFormErrors = Partial<Record<TransactionFormField, string>>

/** Value snapshot of the user-editable fields, taken at each seeding session
 *  boundary (and after resetForAnother) for the isDirty compare; fields
 *  seeding machinery writes after the snapshot are re-baselined at their
 *  write sites. */
interface SeedSnapshot {
  date: string
  description: string
  note: string
  type: TransactionType
  amount: string
  accountId: number | null
  currencyCode: string | null
  budgetId: number | null
  categoryId: number | null
  otherCurrency: boolean
  originalAmount: string
  originalCurrencyCode: string | null
  originalAccountId: number | null
  /** Row value tuples, id excluded (seeded rows mint fresh uuids; identity
   *  is not an edit). */
  rows: Array<[string, string, string, string, number | null]>
  /** Tag ids in pick order (the wire re-orders by name; the compare is
   *  draft vs seed, both local). */
  tags: number[]
}

/** Sentinel Select value for "no auto-adjustment" - the facet stays
 *  informational-only. Same trick as NO_ACCOUNT: the shared Select cannot
 *  hold a null-valued option, and 0 can never collide with a real id. */
export const NO_ADJUSTMENT = 0

/** Pick the account id whose currency matches `currencyCode`, preferring the
 * per-currency default-flagged account and falling back to the first account
 * by the backend's `display_order, name` ordering (the list endpoint already
 * returns them in that order, so `matches[0]` is the first by ordering).
 * Returns null when `currencyCode` is falsy/empty or no account matches.
 * Pure - safe to call inline from a mutation callback or effect. */
const pickAccountForCurrency = (
  accounts: Account[],
  currencyCode: string | null | undefined,
): number | null => {
  if (!currencyCode) return null
  const code = currencyCode.toUpperCase()
  const matches = accounts.filter((a) => a.currency_code.toUpperCase() === code)
  if (matches.length === 0) return null
  return matches.find((a) => a.is_default_for_currency)?.id ?? matches[0].id
}

export function useTransactionForm({
  open,
  copyFrom = null,
  initialValues = null,
  saveAsReceipt = null,
  initialAccountId = null,
  initialDate = null,
  initialType,
  validationToasts = true,
  shared,
  draft = null,
  reseedNonce = 0,
}: UseTransactionFormOptions) {
  const { t } = useTranslation('transactions')
  const { t: tCommon } = useTranslation('common')
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  const { data: accounts = [] } = useAccounts(false)
  const { data: budgets = [] } = useBudgets(false)
  // Every active category of the workspace: the category picker lists them
  // all grouped by budget, so a pick from any budget lands in one step.
  const { data: allCategories = [] } = useWorkspaceCategories(false)
  const { data: enabledCurrencies = [] } = useEnabledCurrencies()
  const balances = useCurrentBalances()
  const multiCurrency = useMultiCurrency()

  const defaultBudgetId =
    budgets.length === 1 ? budgets[0].id : (budgets.find((b) => b.id === workspace?.default_budget_id)?.id ?? null)

  const [date, setDateState] = useState(todayIsoDate())
  const [description, setDescriptionState] = useState('')
  const [type, setType] = useState<TransactionType>('expense')
  const [amount, setAmountState] = useState('')
  const [accountId, setAccountId] = useState<number | null>(null)
  const [currencyCode, setCurrencyCode] = useState<string | null>(null)
  const [budgetId, setBudgetId] = useState<number | null>(null)
  const [categoryId, setCategoryId] = useState<number | null>(null)
  const [otherCurrency, setOtherCurrency] = useState(false)
  const [originalAmount, setOriginalAmount] = useState('')
  const [originalCurrencyCode, setOriginalCurrencyCode] = useState<string | null>(null)
  // The facet's linked-adjustment account; null = the NO_ADJUSTMENT sentinel
  // (informational-only facet, no auto-adjustment booked).
  const [originalAccountId, setOriginalAccountId] = useState<number | null>(null)
  const [detailTab, setDetailTab] = useState<'items' | 'receipts' | null>(null)
  // Rows are the editing source of truth in create mode (nameless rows, '' qty
  // mid-edit, etc. survive). Normalization to the API payload shape happens
  // once, at submit (rowsToItems, utils/transactionItems). Mirrors TransactionItemsEditor.
  const [pendingRows, setPendingRows] = useState<Row[]>([])
  // Category of what the parts leave over; null = the transaction's own.
  const [restCategoryId, setRestCategoryId] = useState<number | null>(null)
  // Tag ids in pick order, seeded from the copied transaction at the
  // session boundary. Like the item rows, never drafted (they are not part
  // of the draft-values type) and normalized to the payload shape at submit.
  const [pendingTags, setPendingTags] = useState<number[]>([])
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null)
  // Session tracker for the render-adjust below: the open flip or a
  // mid-open copyFrom swap (a ?copy= navigation changes the copy source
  // while open stays true) starts a new seeding session. The sentinel
  // initializer (closed, no mode, no source)
  // can never match a real session, so the first open always seeds. List
  // lengths and initialValues are deliberately not session inputs: a
  // refetch that changes a length must never re-seed (it would clear typed
  // edits and remint the idempotency key mid-session), and a changed
  // initialValues object alone stays ignored until the host bumps
  // reseedNonce.
  const [session, setSession] = useState<{
    open: boolean
    mode: 'copy' | 'create' | 'none'
    source: Transaction | null
    reseedNonce: number
  }>({ open: false, mode: 'none', source: null, reseedNonce: 0 })
  // Reference-list lengths the create-mode seeding last saw (the raw
  // enabled-currency list: only data arrival moves them).
  const [seededLens, setSeededLens] = useState({ a: accounts.length, b: budgets.length, c: enabledCurrencies.length })
  // Length of the category list the draft-category guard last saw.
  const [seededAllCategoriesLen, setSeededAllCategoriesLen] = useState(0)
  // Description autocomplete: keyboard highlight index into `suggestions`
  // (-1 = none) and the panel-open flag (follows focus/typing, closed on
  // Escape/Tab/select/blur). Reset in the open-effect and on type change.
  const [highlighted, setHighlighted] = useState(-1)
  const [suggestionsOpen, setSuggestionsOpen] = useState(false)
  // Account/category fields the USER has explicitly chosen this session
  // (Select picks in the hosts). A suggestion choose never overwrites a
  // chosen field; the session seeding below resets the set. Prefill
  // writes themselves never mark (a suggestion may be superseded by a
  // later suggestion), and seeding/reset writes never mark either.
  const [prefillTouched, setPrefillTouched] = useState<{ category: boolean; account: boolean }>({
    category: false,
    account: false,
  })
  // The chosen suggestion's last amount, shown as the "Last: ..." button
  // under the amount field. Set by applySuggestion; cleared by any
  // description write (the hint belongs to the suggestion text the field
  // no longer holds) and at the session boundary. NEVER fills the amount
  // by itself - filling is the button's tap action only.
  const [lastAmountHint, setLastAmountHint] = useState<string | null>(null)
  // Optional note. The "More details" disclosure hosting it is presentation
  // (the fields component derives its open state from the values: open while
  // a note, item rows, the other-currency facet or an adjustment
  // is set, unless the user closed it), so the hook carries only the value.
  const [note, setNote] = useState('')

  // ---- Additions over the moved modal code ----
  // Submit-attempt counter. Hosts key their inline-error display gate and
  // focus-first-invalid pass on it (every error shows after any submit
  // attempt) without owning validation - the gates live in submit().
  // Reset to 0 by the snapshot render-adjust at every seeding boundary
  // and resetForAnother bump, so the count is scoped to one session.
  const [submitCount, setSubmitCount] = useState(0)
  // Seed snapshot for isDirty. State, not a ref: isDirty reads it during
  // render, and render-time ref reads are forbidden. Written by the
  // snapshot render-adjust below - one pass AFTER a seeding boundary,
  // when the committed values ARE the seeded values - and re-baselined
  // per field by rebaselineSeed when machinery writes after it.
  const [seedSnapshot, setSeedSnapshot] = useState<SeedSnapshot | null>(null)
  // Latch naming the session/reset the snapshot was taken at.
  const [snapshottedFor, setSnapshottedFor] = useState<{ session: object; resetCount: number } | null>(null)
  const [resetCount, setResetCount] = useState(0)
  // Re-baseline specific fields of the isDirty snapshot after a
  // seeding-machinery write (the arrival adjust's account/currency/budget
  // fills, draft-value drops, the category guard): the written fields
  // return to clean while every other field keeps its baseline, so a
  // typed edit elsewhere still counts. Never called from user seams.
  const rebaselineSeed = (patch: Partial<SeedSnapshot>) => {
    setSeedSnapshot((prev) => (prev === null ? prev : { ...prev, ...patch }))
  }

  // Merged setters: internal writes report upward through the override so
  // the lifted value never goes stale (create seeding, reset). Without an
  // override they are plain passthroughs - modal behavior is unchanged.
  const setAmount = (value: string) => {
    setAmountState(value)
    shared?.onAmountChange(value)
  }
  const setDate = (value: string) => {
    setDateState(value)
    shared?.onDateChange(value)
  }
  // Any description write retires the current suggestion's amount hint:
  // the hint describes suggestion text the field no longer holds (user
  // typing, session seeding, save-and-add-another reset).
  // applySuggestion writes past this seam via setDescriptionState and
  // then arms the new suggestion's hint - the later write wins the queue.
  const setDescription = (value: string) => {
    setDescriptionState(value)
    setLastAmountHint(null)
  }
  // Downward half: the host's explicit value wins. Value-compare
  // render-adjust on this hook's own state - loop-safe by construction
  // (each write lands on a value that disproves the guard on the
  // immediate re-render) and StrictMode-idempotent.
  if (shared !== undefined && shared.amount !== amount) setAmount(shared.amount)
  if (shared !== undefined && shared.date !== date) setDate(shared.date)

  // Session render-adjust: a session boundary (the open flip, or a mid-open
  // mode swap) seeds every field; React discards this render pass and
  // re-runs the component with the seeded state before anything commits.
  // Seeding runs during render, so this same pass must not consume the
  // values it just queued.
  const mode = copyFrom ? 'copy' : 'create'
  const source = copyFrom ?? null
  // The pickers' option list: hidden currencies drop out for a new record;
  // a copied row keeps its own currency in the list even when hidden, so the trigger never reads as an empty field. The create
  // defaults below pick the first shown entry (the workspace's main
  // currency, which cannot hide). A draft-restored currency that is hidden
  // fails the arrival adjust's list-membership guard and heals to the
  // first shown code - a draft is a new record, so hidden is out for it.
  const currencies = enabledCurrencies.filter(
    (c) => !c.is_hidden || (mode !== 'create' && c.code === currencyCode),
  )
  // Receipt save target, honored in create mode only: a copy is a plain
  // create and never confirms a receipt.
  const receiptSave = mode === 'create' ? saveAsReceipt : null
  const seeding =
    open !== session.open ||
    session.mode !== mode ||
    session.source !== source ||
    reseedNonce !== session.reseedNonce
  if (seeding) setSession({ open, mode, source, reseedNonce })
  if (seeding && open) {
    // Clear leftover item rows and tags from a previous session.
    setPendingRows([])
    setRestCategoryId(null)
    setPendingTags([])
    setDetailTab(null)
    // Suggestion panel starts closed for every fresh open, and the
    // suggestion prefill machinery starts from a clean slate: no guarded
    // fields, no stale Last-amount hint.
    setHighlighted(-1)
    setSuggestionsOpen(false)
    setPrefillTouched({ category: false, account: false })
    setLastAmountHint(null)
    // Copy mode prefills from the source transaction, except the date:
    // always today.
    if (source) {
      setDate(todayIsoDate())
      setDescription(source.description)
      setNote(source.note ?? '')
      setType(source.type)
      setAmount(source.amount)
      setAccountId(source.account_id)
      setCurrencyCode(source.currency_code)
      setCategoryId(source.category_id)
      // Tags are workspace-shared, so copying the ids is safe (unlike
      // archived accounts, a copied tag always resolves).
      setPendingTags(source.tags.map((tag) => tag.id))
      setOtherCurrency(!!source.original_currency_code)
      setOriginalAmount(source.original_amount ?? '')
      setOriginalCurrencyCode(source.original_currency_code)
      // Facet account round-trip. A stored null (informational-only facet,
      // including every row saved before facet accounts existed) stays null -
      // auto-picking here would book an adjustment on an unrelated save. A
      // copy is a create, which rejects archived accounts, so an archived
      // source account falls back to the default-for-currency pick.
      setOriginalAccountId(
        source.original_account_id == null || accounts.some((a) => a.id === source.original_account_id)
          ? source.original_account_id
          : pickAccountForCurrency(accounts, source.original_currency_code),
      )
      // Uncategorized source → fall back to the create-mode default budget
      // so the line items' same-budget category options are usable
      // immediately. Mirrors the create branch's setBudgetId(defaultBudgetId).
      setBudgetId(source.category_budget_id ?? defaultBudgetId)
      // A copy IS a create, so it gets a fresh key like the create branch:
      // a double-click or a network-blip replay of the copy's save returns
      // the original 201 instead of a duplicate.
      setIdempotencyKey(crypto.randomUUID())
    } else {
      const dv = draft?.values ?? null
      // Starting date: the caller's seed (?date=) beats the restored
      // draft's, the draft beats today - the same caller-over-draft order
      // as the type and account seeds below.
      setDate(initialDate ?? (dv?.date !== undefined ? dv.date : todayIsoDate()))
      setDescription(dv?.description ?? '')
      setNote(dv?.note ?? '')
      // Caller seeds win over the draft (?type=), the draft wins over the
      // expense default. initialType is only non-undefined when ?type=
      // explicitly named expense/income (the page pre-resolves it).
      setType(initialType ?? dv?.txType ?? 'expense')
      setAmount(dv?.amount ?? '')
      // Starting account: caller's initial account (?account=) > draft pick
      // (null = explicit No account) > default account of the form's
      // currency > No account. The draft's currency (when present) is the
      // seeded currency; an explicit draft account without a drafted
      // currency is healed by the arrival adjust below once lists land.
      const seededCurrency =
        dv?.currencyCode !== undefined
          ? dv.currencyCode
          : initialAccountId != null
            ? (accounts.find((a) => a.id === initialAccountId)?.currency_code ?? currencies[0]?.code ?? null)
            : (currencies[0]?.code ?? null)
      setCurrencyCode(seededCurrency)
      setAccountId(
        initialAccountId != null
          ? initialAccountId
          : dv?.accountId !== undefined
            ? dv.accountId
            : pickAccountForCurrency(accounts, seededCurrency),
      )
      setBudgetId(dv?.budgetId !== undefined ? dv.budgetId : defaultBudgetId)
      setCategoryId(dv?.categoryId ?? null)
      setOtherCurrency(dv?.otherCurrency ?? false)
      setOriginalAmount(dv?.originalAmount ?? '')
      setOriginalCurrencyCode(dv?.originalCurrencyCode ?? null)
      setOriginalAccountId(dv?.originalAccountId ?? null)
      // Fresh key per open in create mode. Persists across mutation retries
      // within this open session - that's what makes a double-click or a
      // network-blip replay return the original 201 instead of a duplicate.
      setIdempotencyKey(crypto.randomUUID())

      // Receipt seed: applied after the plain-create defaults, on the seeding
      // pass only. Raw state setters, like the defaults above: seeded values
      // never draft and land as the isDirty baseline.
      if (initialValues) {
        const iv = initialValues
        if (iv.date !== undefined) setDate(iv.date)
        if (iv.description !== undefined) setDescription(iv.description)
        if (iv.type !== undefined) setType(iv.type)
        if (iv.amount !== undefined) setAmount(iv.amount)
        if (iv.accountId !== undefined) setAccountId(iv.accountId)
        if (iv.currencyCode !== undefined) setCurrencyCode(iv.currencyCode)
        if (iv.budgetId !== undefined) setBudgetId(iv.budgetId)
        if (iv.categoryId !== undefined) setCategoryId(iv.categoryId)
        if (iv.note !== undefined) setNote(iv.note)
        if (iv.rows !== undefined) setPendingRows(iv.rows)
        if (iv.otherCurrency !== undefined) setOtherCurrency(iv.otherCurrency)
        if (iv.originalAmount !== undefined) setOriginalAmount(iv.originalAmount)
        if (iv.originalCurrencyCode !== undefined) setOriginalCurrencyCode(iv.originalCurrencyCode)
        if (iv.originalAccountId !== undefined) setOriginalAccountId(iv.originalAccountId)
      }
    }
  }

  // Create-mode arrival adjust: apply the data-derived create defaults
  // (initial account / the currency's default account, primary currency,
  // default budget) when the reference lists' lengths change, only for
  // fields still at their seed values - never clears typed edits, never
  // remints the idempotency key.
  if (accounts.length !== seededLens.a || budgets.length !== seededLens.b || enabledCurrencies.length !== seededLens.c) {
    setSeededLens({ a: accounts.length, b: budgets.length, c: enabledCurrencies.length })
    if (open && !source) {
      const dv = draft?.values ?? null
      // A draft that carries an account choice made it EXPLICITLY (null =
      // deliberately No account): the default re-derive must not run, or
      // every cold mount would re-pick an account over the draft's pick.
      const explicitAccount = dv !== null && 'accountId' in dv
      // Only a length-CHANGING refetch re-runs this block (the seededLens
      // gate above): an equal-length refetch re-seeds nothing, so a
      // deliberate No-account pick survives it and is re-picked only by that
      // rare event - the pre-existing limitation, unchanged.
      if (accountId === null && !explicitAccount) {
        const currency = currencyCode ?? currencies[0]?.code ?? null
        const next = initialAccountId ?? pickAccountForCurrency(accounts, currency)
        setAccountId(next)
        const account = next != null ? accounts.find((a) => a.id === next) : undefined
        setCurrencyCode(account ? account.currency_code : currency)
        // Machinery filled these after the snapshot - they are seed
        // values, not user work.
        rebaselineSeed({ accountId: next, currencyCode: account ? account.currency_code : currency })
      } else if (currencyCode == null) {
        // A cold mount with an explicit initial account seeds the account
        // before the accounts list arrives, so its currency could not be
        // derived at seed time and the locked currency select would sit on
        // its placeholder forever (submit then refuses on Choose currency).
        // Heal it here, once the list lands.
        const account = accounts.find((a) => a.id === accountId)
        if (account) {
          setCurrencyCode(account.currency_code)
          rebaselineSeed({ currencyCode: account.currency_code })
        }
      }
      // Draft-restored reference values that no longer exist in the loaded
      // options restore as absent (dropped, never re-derived). Current-value
      // guards (not draft-value guards) so a later valid user pick is left
      // alone; gated on dv so draft-free hosts keep today's behavior.
      if (dv !== null) {
        if (explicitAccount && accountId !== null && !accounts.some((a) => a.id === accountId)) {
          setAccountId(null)
          rebaselineSeed({ accountId: null })
        }
        if (currencyCode !== null && !currencies.some((c) => c.code === currencyCode)) {
          setCurrencyCode(currencies[0]?.code ?? null)
          rebaselineSeed({ currencyCode: currencies[0]?.code ?? null })
        }
        if (budgetId !== null && !budgets.some((b) => b.id === budgetId)) {
          setBudgetId(defaultBudgetId)
          rebaselineSeed({ budgetId: defaultBudgetId })
        }
      }
      if (budgetId === null) {
        setBudgetId(defaultBudgetId)
        rebaselineSeed({ budgetId: defaultBudgetId })
      }
    }
  }

  /** Every user-editable form value as a flat snapshot. Row uuids excluded -
   *  only typed values make an edit. */
  const currentValues = (): SeedSnapshot => ({
    date,
    description,
    note,
    type,
    amount,
    accountId,
    currencyCode,
    budgetId,
    categoryId,
    otherCurrency,
    originalAmount,
    originalCurrencyCode,
    originalAccountId,
    rows: pendingRows.map((r) => [r.name, r.quantity, r.unit_price, r.line_total, r.categoryId ?? null]),
    tags: [...pendingTags],
  })

  const sameSeedSnapshot = (a: SeedSnapshot, b: SeedSnapshot): boolean =>
    a.date === b.date &&
    a.description === b.description &&
    a.note === b.note &&
    a.type === b.type &&
    a.amount === b.amount &&
    a.accountId === b.accountId &&
    a.currencyCode === b.currencyCode &&
    a.budgetId === b.budgetId &&
    a.categoryId === b.categoryId &&
    a.otherCurrency === b.otherCurrency &&
    a.originalAmount === b.originalAmount &&
    a.originalCurrencyCode === b.originalCurrencyCode &&
    a.originalAccountId === b.originalAccountId &&
    a.rows.length === b.rows.length &&
    a.rows.every((row, i) => row.every((v, j) => v === b.rows[i][j])) &&
    a.tags.length === b.tags.length &&
    a.tags.every((v, i) => v === b.tags[i])

  // Snapshot render-adjust: on the render pass AFTER a session boundary (or
  // a resetForAnother bump), the session state variable already holds the
  // new session and the committed field values are the seeded ones - record
  // them as the clean baseline. On the boundary pass itself `session` still
  // reads the old value, so this cannot fire against pre-seed values.
  // Loop-safe by construction: the latch lands on the values it compares.
  if (open && (snapshottedFor?.session !== session || snapshottedFor?.resetCount !== resetCount)) {
    setSnapshottedFor({ session, resetCount })
    setSeedSnapshot(currentValues())
    // The submit counter is per-session display state, not a lifetime
    // count: hosts gate show-all-errors on it, so a stale count from a
    // previous session would greet a fresh open with every error visible.
    // Zeroing here lands on the same discarded-and-rerun pass as the
    // baseline above, so the reopened form commits clean. Within a session
    // this adjust never fires, so a failed submit keeps its errors until
    // the user edits or the session changes.
    setSubmitCount(0)
  }

  // True when any user-editable value differs from the session-boundary
  // snapshot, item rows included. Fields that seeding machinery fills or
  // drops after the snapshot (the arrival adjust, the draft-value drops,
  // the category guard) are re-baselined at their write sites, so they
  // never read as edits; everything the user types or picks does.
  const isDirty = open && seedSnapshot !== null && !sameSeedSnapshot(currentValues(), seedSnapshot)

  const { data: categories = [] } = useQuery({
    queryKey: wsKey(workspace?.id, ['categories', budgetId]),
    queryFn: () => budgetsApi.listCategories(budgetId!),
    enabled: open && !!budgetId && type !== 'adjustment',
  })
  // Draft-restored categoryId guard: the picker's list (every active
  // category of the workspace) arrives after seeding via its own query, so
  // a restored category that no longer exists there restores as absent
  // once the list lands. Length-keyed like the accounts arrival adjust;
  // gated on restored draft values only. A kept category also re-derives
  // the budget from its own budget_id: an older draft can carry a category
  // without the budget key today's pick seam always writes alongside it.
  if (allCategories.length !== seededAllCategoriesLen) {
    setSeededAllCategoriesLen(allCategories.length)
    if (open && draft?.values != null && categoryId !== null) {
      const picked = allCategories.find((c) => c.id === categoryId)
      if (picked === undefined) {
        setCategoryId(null)
        rebaselineSeed({ categoryId: null })
      } else if (picked.budget_id !== budgetId) {
        setBudgetId(picked.budget_id)
        rebaselineSeed({ budgetId: picked.budget_id })
      }
    }
  }

  // Frequent descriptions for the description autocomplete, cached per type.
  // Keyed inside the ['transactions'] family so every transaction mutation's
  // invalidation (including this form's own save) refetches it - a
  // just-saved description shows up in the next open's suggestions.
  const { data: freq } = useQuery({
    queryKey: wsKey(workspace?.id, ['transactions', 'frequent-descriptions', type]),
    queryFn: () => transactionsApi.getFrequentDescriptions({ transaction_type: [type], limit: 6 }),
    enabled: open && description.trim().length >= 2,
    staleTime: 60_000,
  })

  // Substring matches of what is typed, excluding the exact match (typing a
  // remembered description verbatim needs no suggestion). Never auto-applied:
  // a suggestion lands in the field only on explicit Enter or click.
  const suggestions = (freq?.items ?? [])
    .filter((s) => {
      const q = description.trim().toLowerCase()
      return s.description.toLowerCase().includes(q) && s.description.toLowerCase() !== q
    })
    .slice(0, 6)
  const showSuggestions =
    open && suggestionsOpen && suggestions.length > 0 && description.trim().length >= 2

  const mutation = useMutation({
    mutationFn: async (amounts: { amount: string; originalAmount: string }) => {
      const payload = {
        date,
        description: description.trim(),
        // Always sent, even as null: one payload shape for create and the
        // receipt confirm.
        note: note.trim() || null,
        type,
        // Already-normalized drafts (handleSubmit): the fields keep what
        // the user typed, the wire gets dot-decimal.
        amount: amounts.amount,
        account_id: accountId,
        currency_code: currencyCode,
        category_id: type === 'adjustment' ? null : categoryId,
        original_amount: otherCurrency ? amounts.originalAmount : null,
        original_currency_code: otherCurrency ? originalCurrencyCode : null,
        // Always sent, even as null: null means the informational-only
        // facet, a real id auto-creates the adjustment on that account.
        original_account_id: otherCurrency ? originalAccountId : null,
        // Tag ids ride create and the receipt confirm (both share this
        // payload), so no save path can silently clear them.
        tags: pendingTags,
      }
      // Inline the items on the create call and send the idempotency key as
      // a header: one atomic tx + items commit. Adjustments carry no items:
      // the list is hidden for them, so rows parked in state (items added
      // before a switch to adjustment) must not ride along invisibly on the
      // payload. An empty list matches the schema's omitted default exactly.
      const items =
        type === 'adjustment'
          ? []
          : rowsToItems(pendingRows, itemFallbackName(categoryOptions, categoryId, t('items.part')))
      const opts = { idempotencyKey: idempotencyKey ?? undefined }
      // A receipt save confirms the stored receipt instead: the server
      // attaches its photo to the new transaction, so nothing is uploaded.
      const trans = receiptSave
        ? await receiptsApi.confirm(
            receiptSave.receiptId,
            { ...payload, items, remainder_category_id: receiptSave.remainderCategoryId ?? null },
            opts,
          )
        : await transactionsApi.create(
            { ...payload, items, remainder_category_id: items.length > 0 ? restCategoryId : null },
            opts,
          )
      return { trans, viaReceipt: receiptSave !== null }
    },
    onSuccess: ({ viaReceipt }) => {
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['transactions']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['current-balances']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['account-balance']) })
      // The calendar's range windows aggregate these rows in a separate
      // family (see useCalendar), so a save booked from /calendar - its
      // add affordance opens this form with ?date= - refetches them on
      // return.
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['calendar']) })
      // A confirmed receipt leaves the queue: its list and detail entries sit
      // under the receipts family (prefixed 'receipts'). invalidateReceipts
      // leaves the photo bytes alone (a family-wide refetch would download
      // every mounted photo).
      if (viaReceipt) invalidateReceipts(queryClient, workspace?.id)
      toast.success(t('form.added'))
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('form.saveFailed'))),
  })

  /** Field-keyed validation messages for inline display. Pure compute over
   *  the current values with no state writes - render-safe, so the derived
   *  errors below can call it on every render. Key precedence matches the
   *  gate order in submit. */
  const validate = (): TransactionFormErrors => {
    const errors: TransactionFormErrors = {}
    if (!description.trim()) errors.description = t('form.descriptionRequired')
    if (!amount) {
      errors.amount = t('form.amountRequired')
    } else if (normalizeAmountInput(amount) === null) {
      errors.amount = tCommon('validation.amountInvalid')
    }
    if (originalAmount !== '' && normalizeAmountInput(originalAmount) === null) {
      errors.originalAmount = tCommon('validation.amountInvalid')
    }
    if (type === 'adjustment' && !accountId) errors.accountId = t('form.adjustmentNeedsAccount')
    if (!currencyCode) errors.currencyCode = t('form.chooseCurrency')
    return errors
  }

  // Live field errors, re-derived every render from the same predicates the
  // submit gates use - the inline hints can never disagree with the gate.
  // Hosts gate DISPLAY (an error appears after its field's first invalid
  // blur, then tracks every keystroke, and all errors appear after a submit
  // attempt) on their own latches; the errors themselves never gate
  // anything.
  const errors = validate()

  /** Runs the validation gates and the save. The guards below are the
   *  modal's old handleSubmit checks, same order and same messages, and they
   *  remain the SUBMIT GATE - the field errors from validate() are
   *  display-only and never gate. Resolves after the mutation's
   *  invalidations and toasts have run; hosts await this and close on ok.
   *  transactionId is set when the save went through the receipt confirm
   *  endpoint. */
  const submit = async (): Promise<{ ok: boolean; transactionId?: number }> => {
    setSubmitCount((n) => n + 1)
    if (!description.trim()) {
      if (validationToasts) toast.error(t('form.descriptionRequired'))
      return { ok: false }
    }
    if (!amount) {
      if (validationToasts) toast.error(t('form.amountRequired'))
      return { ok: false }
    }
    const normAmount = normalizeAmountInput(amount)
    if (normAmount === null) {
      if (validationToasts) toast.error(tCommon('validation.amountInvalid'))
      return { ok: false }
    }
    // The other-currency amount is optional: an empty field keeps today's
    // empty payload, a typed one must parse.
    const normOriginalAmount = originalAmount === '' ? '' : normalizeAmountInput(originalAmount)
    if (normOriginalAmount === null) {
      if (validationToasts) toast.error(tCommon('validation.amountInvalid'))
      return { ok: false }
    }
    if (type === 'adjustment' && !accountId) {
      if (validationToasts) toast.error(t('form.adjustmentNeedsAccount'))
      return { ok: false }
    }
    if (!currencyCode) {
      if (validationToasts) toast.error(t('form.chooseCurrency'))
      return { ok: false }
    }
    // The split says inline what is wrong; the toast tells why nothing was
    // saved when that line is scrolled out of view.
    if (type !== 'adjustment') {
      const balance = splitBalance(pendingRows, normAmount)
      if (pendingRows.some(hasInvalidNumber)) {
        toast.error(t('items.invalid'))
        return { ok: false }
      }
      if (balance !== null && balance.over > 0) {
        toast.error(t('items.over', { amount: formatAmount(balance.over.toFixed(2), currencyCode) }))
        return { ok: false }
      }
    }
    try {
      const { trans, viaReceipt } = await mutation.mutateAsync({ amount: normAmount, originalAmount: normOriginalAmount })
      return { ok: true, transactionId: viaReceipt ? trans.id : undefined }
    } catch {
      // The API error toast already fired in onError above.
      return { ok: false }
    }
  }

  /** Save-and-add-another: clear the per-transaction fields (description,
   *  amount, category, note, item rows), keep type,
   *  account, date, and the budget/currency picks, and remint the
   *  idempotency key so the next save cannot replay the previous one. The
   *  resetCount bump hands the snapshot adjust above a new baseline: the
   *  cleared form reads clean (not dirty) and the error map clears once the
   *  setters commit. */
  const resetForAnother = () => {
    setDescription('')
    setAmount('')
    setCategoryId(null)
    setNote('')
    setPendingRows([])
    setRestCategoryId(null)
    setPendingTags([])
    setIdempotencyKey(crypto.randomUUID())
    setResetCount((n) => n + 1)
  }

  // One shared option builder for the account picker (components/accounts/
  // accountOptions): kind icon leading, plain name, balance secondary with
  // the currency code only in multi-currency workspaces. The form's
  // currency floats its default-flagged account to the top.
  const { options: accountOptions } = useAccountOptions({ currency: currencyCode ?? undefined })
  const { options: accountOptionsWithNone } = useAccountOptions({
    currency: currencyCode ?? undefined,
    includeNone: true,
    noneLabel: t('noAccount'),
    noneHint: t('noAccountHint'),
  })
  const categoryOptions = categories.map((c) => ({ value: c.id, label: c.name, leading: recordGlyph(c) }))
  // The list-add row's picker lists "Uncategorized" as a real first option
  // (the transaction form's own picker is the grouped CategoryPicker, whose
  // list spans every budget). The plain list above stays sentinel-free: the
  // items editor prepends its own inherit row (value 0) to it, and the
  // receipt check reads its values as the set of categories a remainder may
  // take - a second 0 in that list would light two rows at once and read
  // as a category.
  const transactionCategoryOptions = [
    { value: NO_CATEGORY, label: t('form.uncategorized') },
    ...categoryOptions,
  ]
  // Adjustments must book to an account (an account-less adjustment moves no
  // balance), so the sentinel disappears from the option list for them; a
  // stale null accountId then simply shows the placeholder. Everywhere else
  // the sentinel list applies, with "No account" LAST.
  const accountSelectOptions = type === 'adjustment' ? accountOptions : accountOptionsWithNone
  // Sentinel FIRST, then the accounts holding the facet currency (the only
  // legal adjustment targets). Plain names - every option shares one
  // currency, so a code suffix would be noise. Archived accounts are not
  // offered (an edited row's archived account shows the placeholder, like
  // the account select); an empty list leaves the sentinel alone.
  const adjustmentAccountOptions = [
    { value: NO_ADJUSTMENT, label: t('form.noAdjustment') },
    ...accounts
      .filter((a) => originalCurrencyCode != null && a.currency_code.toUpperCase() === originalCurrencyCode.toUpperCase())
      .map((a) => ({
        value: a.id,
        label: a.name,
        secondary: a.exclude_from_totals ? t('leftOut') : balanceSecondary(balances.get(a.id), multiCurrency),
        leading: recordGlyph(a),
      })),
  ]

  // ---- Draft writes ----
  // The returned setters below are the USER-action seams (the fields
  // components and the /new page call them from change handlers); each
  // merges its field into the /new draft through the debounced controller.
  // Internal machinery (seeding and resetForAnother) keeps the raw state
  // setters: a restore must not re-write itself, and the reset after
  // save-and-add-another must not resurrect the just-cleared draft.
  const draftUpdate = (patch: Partial<NewFormDraftValues>) => {
    draft?.controller.update(patch)
  }
  const changeDescription = (v: string) => {
    setDescription(v)
    draftUpdate({ description: v })
  }
  const changeType = (v: TransactionType) => {
    setType(v)
    draftUpdate({ txType: v })
  }
  const changeCurrencyCode = (v: string | null) => {
    setCurrencyCode(v)
    draftUpdate({ currencyCode: v })
  }
  const changeBudgetId = (v: number | null) => {
    setBudgetId(v)
    draftUpdate({ budgetId: v })
  }
  const changeCategoryId = (v: number | null) => {
    setCategoryId(v)
    // The budget follows the category: the picker lists categories of all
    // budgets, so the pick carries its own budget (the same derivation the
    // suggestion prefill applies). Picking "Uncategorized" keeps the
    // current budget - there is nothing to derive from, and the typed
    // line items keep their options.
    const picked = v !== null ? allCategories.find((c) => c.id === v) : undefined
    if (picked !== undefined) setBudgetId(picked.budget_id)
    // A part's category must share the transaction category's budget: drop
    // the ones the new pick cannot carry, so the save is not refused.
    const allowed = (id: number | null | undefined): boolean =>
      id == null || (picked !== undefined && allCategories.some((c) => c.id === id && c.budget_id === picked.budget_id))
    if (!pendingRows.every((row) => allowed(row.categoryId))) {
      setPendingRows(pendingRows.map((row) => (allowed(row.categoryId) ? row : { ...row, categoryId: null })))
    }
    if (!allowed(restCategoryId)) setRestCategoryId(null)
    draftUpdate(picked !== undefined ? { categoryId: v, budgetId: picked.budget_id } : { categoryId: v })
  }
  const changeOtherCurrency = (v: boolean) => {
    setOtherCurrency(v)
    draftUpdate({ otherCurrency: v })
  }
  const changeOriginalAmount = (v: string) => {
    setOriginalAmount(v)
    draftUpdate({ originalAmount: v })
  }
  const changeNote = (v: string) => {
    setNote(v)
    draftUpdate({ note: v })
  }

  /** Picking a real account locks the currency to the account's (changing the
      currency means changing the account). Re-selecting the sentinel clears the
      account but KEEPS the currency - it just becomes editable again. */
  const handleAccountChange = (value: number) => {
    if (value === NO_ACCOUNT) {
      setAccountId(null)
      draftUpdate({ accountId: null })
      return
    }
    setAccountId(value)
    const next = accounts.find((a) => a.id === value)
    if (next) setCurrencyCode(next.currency_code)
    // Draft the pick WITH its locked currency - the raw setCurrencyCode
    // above is not a user seam, so without this a restore would seed the
    // account with the primary currency instead of the account's.
    draftUpdate(next ? { accountId: value, currencyCode: next.currency_code } : { accountId: value })
  }

  /** Switching the facet currency re-picks its account (per-currency default
      first, else the first by ordering, else none - informational-only): a
      previous pick cannot survive the switch, it holds the old currency. */
  const handleOriginalCurrencyChange = (code: string) => {
    setOriginalCurrencyCode(code)
    const pick = pickAccountForCurrency(accounts, code)
    setOriginalAccountId(pick)
    draftUpdate({ originalCurrencyCode: code, originalAccountId: pick })
  }

  /** The sentinel maps back to null - the informational-only facet. */
  const handleAdjustmentAccountChange = (value: number) => {
    const next = value === NO_ADJUSTMENT ? null : value
    setOriginalAccountId(next)
    draftUpdate({ originalAccountId: next })
  }

  /** Mark a field user-chosen this session - later suggestion chooses never
   *  overwrite it. Called from the hosts' account/category Select onChange
   *  seams ONLY (never from seeding, prefill, or reset writes - those are
   *  not user picks of those fields). */
  const markPrefillTouched = (field: 'category' | 'account') => {
    setPrefillTouched((prev) => ({ ...prev, [field]: true }))
  }

  /** Accept a frequent-description suggestion: set the description, close
   *  the panel, and prefill the fields the user has not chosen this
   *  session - the category (with its budget) and the account (its
   *  currency follows via handleAccountChange, exactly like a manual
   *  pick). A suggestion's own prefill never marks a field guarded, so a
   *  later suggestion may still refresh it. Values missing from the
   *  loaded options - an archived or other-budget category, an archived
   *  account, or an older backend omitting the fields entirely - are
   *  skipped: no prefill, no error. The last amount is only ever SHOWN;
   *  filling it is the hint button's tap action, never automatic. */
  const applySuggestion = (s: FrequentDescriptionItem) => {
    setDescriptionState(s.description)
    // Accepting a suggestion is a user action: the accepted description
    // drafts like a typed one. The raw setter (not the merged setDescription)
    // keeps the hint arming below intact.
    draftUpdate({ description: s.description })
    setSuggestionsOpen(false)
    setHighlighted(-1)
    setLastAmountHint(s.last_amount ?? null)
    // Category: only when the loaded (per-budget, unarchived) category
    // list still offers it. The budget comes from the loaded category's
    // own budget_id - with a per-budget list it equals the current
    // budgetId, so the write is a same-value no-op that keeps the
    // category/budget pairing explicit. The wire's last_budget_id is
    // deliberately not read: the loaded list is the only source of truth
    // for what a Select can actually show.
    if (!prefillTouched.category && s.last_category_id != null) {
      const category = categories.find((c) => c.id === s.last_category_id)
      if (category) {
        setCategoryId(category.id)
        setBudgetId(category.budget_id)
      }
    }
    // Account: only when the loaded account list still offers it. Routed
    // through handleAccountChange so the currency follows the account -
    // changing the account still drives the currency.
    if (!prefillTouched.account && s.last_account_id != null && accounts.some((a) => a.id === s.last_account_id)) {
      handleAccountChange(s.last_account_id)
    }
  }

  /** Combobox keyboard semantics for the description field (mirrors
   *  useListboxPanel): arrows move the highlight with wrap, Enter accepts the
   *  highlighted suggestion (preventDefault - no form submit) or falls through
   *  natively so the typed text submits as-is, Escape/Tab close the panel.
   *  Escape is consumed (stopPropagation) so the surrounding Modal does not
   *  also close - same rationale as the listbox panels. */
  const handleDescriptionKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!showSuggestions) return
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        setHighlighted((prev) => (prev < 0 ? 0 : (prev + 1) % suggestions.length))
        break
      case 'ArrowUp':
        e.preventDefault()
        setHighlighted((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1))
        break
      case 'Enter':
        // Bounds check: a mid-flight refetch can shrink the list under a
        // highlight set against the previous render's rows.
        if (highlighted >= 0 && highlighted < suggestions.length) {
          e.preventDefault()
          applySuggestion(suggestions[highlighted])
        }
        break
      case 'Escape':
        e.preventDefault()
        e.stopPropagation()
        setSuggestionsOpen(false)
        break
      case 'Tab':
        setSuggestionsOpen(false)
        break
    }
  }

  // The copied row's own category while the picker's active list no
  // longer holds it (archived since the row was saved): the picker adds it
  // back under its budget so the trigger keeps showing the row's own value
  // instead of reading as an empty field. Same rule as the planned and
  // recurring forms' stored options; create mode has none.
  const storedCategory =
    source !== null && source.category_id !== null && !allCategories.some((c) => c.id === source.category_id)
      ? { id: source.category_id, budget_id: source.category_budget_id ?? 0, name: source.category_name ?? '' }
      : null

  // Stable discriminator for the current seeding session: hosts key their
  // fields component on it so a session change remounts it - the remount is
  // the reset for that component's local state (disclosure latches, focus
  // one-shots, touched maps) and re-fires its per-open autoFocus. The
  // nonce suffix appears only after an explicit re-seed request (the /new
  // draft notice's Discard), so every other host's keys stay unchanged.
  const sessionKey = `${session.open ? 'o' : 'c'}-${session.mode}-${session.source?.id ?? 'new'}${
    session.reseedNonce > 0 ? `-${session.reseedNonce}` : ''
  }`

  return {
    // Field values (budgetId is derived state: the budget of the chosen
    // category, falling back to the workspace default while the record is
    // uncategorized - it drives the line items' same-budget options and the
    // list-add row's category gate); mode discriminates copy/create
    // for host UI gates
    mode,
    date, description, type, amount, accountId, currencyCode, budgetId, categoryId,
    otherCurrency, originalAmount, originalCurrencyCode, originalAccountId,
    note, pendingRows, restCategoryId,
    storedCategory,
    pendingTags, setPendingTags,
    // Combobox + detail-tab state (detailTab is modal-only UI state that the
    // session seeding resets; /new-style hosts ignore it)
    highlighted, suggestionsOpen, detailTab,
    // Setters (draft-writing wrappers where the seam is a user action;
    // setDate/setAmount stay the merged shared-seam versions - the /new
    // page owns the draft writes for the lifted amount/date rows)
    setDate, setDescription: changeDescription, setType: changeType,
    setAmount, setCurrencyCode: changeCurrencyCode, setBudgetId: changeBudgetId,
    setCategoryId: changeCategoryId, setOtherCurrency: changeOtherCurrency,
    setOriginalAmount: changeOriginalAmount, setNote: changeNote,
    setPendingRows, setRestCategoryId, setHighlighted, setSuggestionsOpen, setDetailTab,
    // Suggestion prefill (choosing a suggestion fills untouched fields;
    // the Last-amount hint value and its never-automatic fill contract)
    lastAmountHint, applySuggestion, markPrefillTouched,
    // Seed seam for a page-side machinery fill (the ?favorite= deep
    // link): re-baselines the given fields of the isDirty snapshot so a
    // machinery write that lands after the snapshot reads as the clean
    // baseline, not user work. The patch must cover exactly the fields
    // the fill wrote, never anything the user typed, and it is never
    // called from a user seam.
    rebaselineSeed,
    // Field-change handlers (sentinel mapping + currency re-pick logic)
    handleAccountChange, handleOriginalCurrencyChange, handleAdjustmentAccountChange,
    handleDescriptionKeyDown,
    // Derived option lists
    accountOptions, categoryOptions, transactionCategoryOptions, accountSelectOptions,
    currencies, adjustmentAccountOptions,
    // Autocomplete derivations
    suggestions, showSuggestions,
    // Submit path
    submit, isSaving: mutation.isPending,
    errors, validate,
    // Session lifecycle. resetCount: the save-and-add-another reset tick.
    // A reset does not change sessionKey, so hosts that keep the fields
    // mounted across one (the /new page) key per-session display state on
    // this tick instead - read during render, never cached outside it.
    sessionKey, submitCount, isDirty, resetCount, resetForAnother,
  }
}

/** The hook's full return value, for hosts that thread it into a
 *  presentational fields component as one prop. */
export type UseTransactionFormReturn = ReturnType<typeof useTransactionForm>
