import { useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Info, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { transactionsApi, transfersApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import type { Transaction } from '../types'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { useAuth } from '../contexts/AuthContext'
import { usePermissions } from '../hooks/usePermissions'
import { useAccounts, useExtractionConfig, useWorkspaceCategories } from '../hooks/useDomain'
import { useFavorites } from '../hooks/useFavorites'
import { useIsTouch } from '../hooks/useBreakpoint'
import { useTransactionForm } from '../hooks/useTransactionForm'
import { useTransferForm } from '../hooks/useTransferForm'
import { intParam } from '../utils/params'
import { formatAmount } from '../utils/format'
import { isIsoDate, todayIsoDate } from '../utils/dates'
import { createFormDraftController, formDraftKey, readFormDraft } from '../utils/formDraft'
import FormPage from '../components/layout/FormPage'
import TransactionFormFields from '../components/transactions/TransactionFormFields'
import TransferFormFields from '../components/transactions/TransferFormFields'
import AmountField from '../components/transactions/AmountField'
import FavoriteChips from '../components/transactions/FavoriteChips'
import FavoriteFormModal, { type FavoriteDefaults } from '../components/transactions/FavoriteFormModal'
import SegmentedControl from '../components/common/SegmentedControl'
import DateQuickPick from '../components/common/DateQuickPick'
import ConfirmDialog from '../components/common/ConfirmDialog'
import ScanReceiptButton from '../components/receipts/ScanReceiptButton'
import { labelClass, primaryButtonClass, secondaryButtonClass } from '../components/common/formStyles'
import type { Favorite } from '../types'

// Which footer action is in flight (drives the clicked button's spinner;
// both buttons disable on it, closing the click-to-mutation-start gap).
type SaveAction = 'save' | 'another' | null

/** The page's type segments. The transaction hook's own type state also
 *  holds 'adjustment' (the More-details switch owns it and disables the
 *  segments); 'transfer' is page-only - it swaps the hosted field
 *  component, so it never maps onto the hook's type. */
type NewRecordType = 'expense' | 'income' | 'transfer'

/** Create-only host for the transaction AND transfer forms: URL-seeded
 *  (?type=, ?account=, ?copy=) create mode inside a FormPage, with the
 *  type/amount/date rows shared above both field flavors (switching type
 *  keeps amount and date), the sticky two-action footer, and an
 *  unsaved-changes confirm on close. Edit stays in the modals. */
export default function NewTransactionPage() {
  const { t } = useTranslation('transactions')
  const { t: tTransfers } = useTranslation('transfers')
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { workspace, isLoading: workspaceLoading } = useWorkspace()
  const { user } = useAuth()
  const { canWrite } = usePermissions()
  const { enabled: extractionEnabled } = useExtractionConfig()
  const isTouch = useIsTouch()

  // URL-state contract: the seeds are read ONCE at mount (lazy
  // initializers); nothing on this page ever writes the URL, and the type
  // param is never re-written when the user switches segments. Param-only
  // navigation cannot re-run initializers anyway, but the lazy form keeps
  // that a property of construction rather than of router internals.
  const typeParam = searchParams.get('type')
  const [initialAccountId] = useState(() => intParam(searchParams, 'account'))
  const [sharedType, setSharedType] = useState<NewRecordType>(() =>
    // 'income' and 'transfer' seed their segment; every other value reads
    // as expense.
    typeParam === 'income' || typeParam === 'transfer' ? typeParam : 'expense',
  )
  const [copyId] = useState(() => intParam(searchParams, 'copy'))
  // ?favorite= (the BottomNav long-press pick): read once at mount like
  // every seed param; applied below once the form's option lists have
  // loaded, and consumed by a latch so a re-render never re-applies.
  const [favoriteSeedId] = useState(() => intParam(searchParams, 'favorite'))
  // Prompt state for Save-as-favorite (mount-per-use: the modal renders
  // while defaults are set). Null = closed.
  const [favoriteDefaults, setFavoriteDefaults] = useState<FavoriteDefaults | null>(null)
  // ?date= (the calendar's add affordance): the form's starting date. A
  // value that is not a whole ISO date reads as unset - today - the same
  // degrade the /calendar page applies to its own date param. Read once at
  // mount like every seed param, and both form hooks seed it over the
  // stored draft's date, the way ?type= does.
  const [initialDate] = useState(() => {
    const value = searchParams.get('date')
    return value !== null && isIsoDate(value) ? value : null
  })
  const isTransfer = sharedType === 'transfer'

  // Favorites and the reference pools the favorite fill validates against:
  // an account/category the loaded active lists no longer offer (archived
  // or deleted) is skipped by the fill. The accounts query is the same
  // cache entry the form hook observes; the workspace-category pool spans
  // every budget, because a favorite's category may belong to another
  // budget than the form currently shows.
  const { data: favorites = [], isSuccess: favoritesLoaded } = useFavorites(workspace !== null)
  const { data: accounts = [], isSuccess: accountsLoaded } = useAccounts(false)
  const { data: workspaceCategories = [], isSuccess: workspaceCategoriesLoaded } = useWorkspaceCategories(false)
  // Consumed seed latch (id) and the deferred amount-focus request (the
  // apply runs during render, so its amount focus lands one commit later).
  const [seededFavoriteId, setSeededFavoriteId] = useState<number | null>(null)
  const [seedFocusAmount, setSeedFocusAmount] = useState(false)
  const seedFocusDoneRef = useRef(false)

  // Copy-mode source. Keyed INSIDE the ['transactions'] family prefix so the
  // family's existing invalidation calls (create/edit/delete in the form hook
  // and the list pages) refetch it, like TransfersPage's edit-prefill query.
  const copyQuery = useQuery({
    queryKey: wsKey(workspace?.id, ['transactions', 'detail', copyId]),
    queryFn: () => transactionsApi.get(copyId!),
    enabled: copyId !== null,
  })
  // Terminal error counts as known: a failed copy fetch degrades to plain
  // create mode (silent, like an optional-enhancement query - the URL keeps
  // ?copy= and the user can retry by reloading).
  const copyKnown = copyId === null || copyQuery.isSuccess || copyQuery.isError
  const copySource = copyQuery.data ?? null
  // The form hooks' shared open flag (the tx hook's open below; the
  // transfer hook mirrors it with its own copy_transfer gate). False while
  // the workspace query is still resolving - the copy-seed re-assert below
  // keys on this flag settling true.
  const txHooksOpen = copyKnown && workspace !== null

  // Transfer repeat seed, transfer flavor (the record page's Repeat
  // action navigates here with ?copy_transfer=). Keyed INSIDE the
  // ['transfers'] family prefix - the same entry the transfer record page
  // and the list's edit prefill read - so the family's existing
  // invalidation calls refetch it. Terminal error counts as known:
  // silent degradation to plain create, the ?copy= contract.
  const [copyTransferId] = useState(() => intParam(searchParams, 'copy_transfer'))
  const copyTransferQuery = useQuery({
    queryKey: wsKey(workspace?.id, ['transfers', 'detail', copyTransferId]),
    queryFn: () => transfersApi.get(copyTransferId!),
    enabled: copyTransferId !== null,
  })
  const copyTransferKnown = copyTransferId === null || copyTransferQuery.isSuccess || copyTransferQuery.isError
  const copyTransferSource = copyTransferQuery.data ?? null

  // ---- /new draft persistence ----
  // Dormant under ?copy=/?copy_transfer=/?favorite=: no restore, no write,
  // no delete - a copy or favorite seed would fight the stored draft, and
  // seed-mode edits must not clobber a stored draft either. Query params
  // win over the draft everywhere.
  const draftDormant = copyId !== null || copyTransferId !== null || favoriteSeedId !== null
  const activeDraftKey = !draftDormant && user && workspace ? formDraftKey(user.id, workspace.id) : null
  // Read ONCE per key (pure read; a useMemo re-runs only if user/workspace
  // resolve or change). On a cold mount the key exists only once the
  // workspace query resolves - which is also when the hooks' open flips
  // true (see below), so their first seeding pass consumes the draft.
  const restoredDraft = useMemo(
    () => (activeDraftKey !== null ? readFormDraft(activeDraftKey) : null),
    [activeDraftKey],
  )
  const draftController = useMemo(
    () => (activeDraftKey !== null ? createFormDraftController(activeDraftKey, restoredDraft?.values ?? null) : null),
    [activeDraftKey, restoredDraft],
  )
  // Hides the notice after the draft is consumed (saved or discarded);
  // controller writes continue either way - fresh edits after a clear start
  // a new draft.
  const [draftConsumed, setDraftConsumed] = useState(false)
  const [draftSeeded, setDraftSeeded] = useState(false)
  const [reseedNonce, setReseedNonce] = useState(0)
  // Flush pending debounced writes when the user leaves mid-edit (the core
  // draft scenario). The controller closure holds the latest values - no
  // React state is read here. Removals (logout/workspace switch) bump the
  // controller's generation, aborting this write after their clear.
  useEffect(() => () => draftController?.flush(), [draftController])
  // ?type= wins over the draft's txType; 'transfer' maps to the page
  // segment only (the hook keeps its own expense default until a real
  // segment switch, exactly as before).
  const paramType = typeParam === 'income' || typeParam === 'expense' ? typeParam : undefined

  // Lifted amount/date rows, shared by both form flavors through the hooks'
  // override seam: each hook's internal state tracks the lifted values
  // continuously, so switching type keeps amount and date by construction.
  // The amount seeds from the copy source when the cache is already warm on
  // mount; the copy-seed adjust below re-asserts it after both form hooks
  // have seeded.
  const [sharedAmount, setSharedAmount] = useState(() => copySource?.amount ?? '')
  const [sharedDate, setSharedDate] = useState(() => initialDate ?? todayIsoDate())
  // Copy source object the lifted amount was last seeded from (null = none
  // yet). Deliberately NOT initialized to copySource: on a warm mount the
  // first render must still run the seeding assert below.
  const [seededCopy, setSeededCopy] = useState<Transaction | null>(null)
  // Prev-latch on the hooks' open flag for the re-assert below, initialized
  // to the flag's first value: a mount that is already open is settled, and
  // the assert below owns that pass.
  const [seededOnOpen, setSeededOnOpen] = useState(txHooksOpen)
  const [amountTouched, setAmountTouched] = useState(false)
  // Set after a failed submit: every field error shows until the next
  // successful save-and-add-another (first-blur-then-keystroke timing
  // otherwise).
  const [showAllErrors, setShowAllErrors] = useState(false)
  const [focusTick, setFocusTick] = useState(0)
  const amountRef = useRef<HTMLInputElement | null>(null)
  // One-way arm for the amount's touched latch: a blur counts only after
  // the user typed in the field or a submit ran. Pristine blurs (the first
  // click elsewhere, a window switch, the scan focus steal) never latch,
  // so an untouched form stays error-free.
  const amountInteractedRef = useRef(false)
  const shared = {
    amount: sharedAmount,
    onAmountChange: setSharedAmount,
    date: sharedDate,
    onDateChange: setSharedDate,
  }

  const txDraft =
    draftController !== null
      ? { controller: draftController, values: draftConsumed ? null : (restoredDraft?.values ?? null) }
      : undefined
  const txForm = useTransactionForm({
    // The gate: machinery starts only once the copy seed has resolved, so the
    // hook seeds exactly once with the final copyFrom (no create-then-copy
    // double seed, no category query firing against a form that is about to
    // be re-seeded). With no ?copy= the flag is true on first render, which
    // IS the "hook runs with open=true" contract. open also waits for the
    // workspace: the draft key needs it, and the first seeding pass must run
    // with the draft in hand (cold mounts - the hooks would otherwise seed
    // before the draft key exists and the restore would never land).
    open: txHooksOpen,
    copyFrom: copySource,
    validationToasts: false, // the page shows field errors inline; save toasts stay
    initialAccountId,
    // The calendar's ?date= seed: create mode only, over the draft's date
    // (copy ignores it - a copy always starts today).
    initialDate,
    // The transaction hook's type seeds from the segment; 'transfer' hides
    // this form, so its internal type stays expense until a real switch.
    // ?type= explicit param > draft txType > segment value > 'expense'.
    initialType: paramType ?? (isTransfer ? undefined : sharedType === 'income' ? 'income' : undefined),
    shared,
    draft: txDraft,
    reseedNonce,
  })
  // Same arrival gate for the transfer flavor: machinery starts only once
  // the copy_transfer seed has resolved, so the hook seeds exactly once
  // with the final repeatFrom (no create-then-repeat double seed). Without
  // the param the flag is true on first render - plain create is
  // unchanged. The workspace wait mirrors the transaction hook (draft key).
  const transferForm = useTransferForm({
    open: copyTransferKnown && workspace !== null,
    repeatFrom: copyTransferSource,
    validationToasts: false,
    // The calendar's ?date= seed: create mode only, over the draft's
    // date (a repeat re-dates to today - the source owns its fields),
    // mirroring the transaction hook above.
    initialDate,
    shared,
    draft: txDraft,
    reseedNonce,
  })

  const [confirmOpen, setConfirmOpen] = useState(false)
  const [savingAction, setSavingAction] = useState<SaveAction>(null)

  // Fill the form from a favorite (a chip tap or the ?favorite= seed).
  // Every write goes through the hook's returned draft-writing setters, so
  // the draft captures the applied values like any edit - except the
  // lifted amount, whose draft write the page owns, so setAmount's upward
  // report is echoed into the controller here. A favorite whose account or
  // category the loaded active lists no longer offer (archived or deleted)
  // skips that field; the budget rides along from the favorite (the
  // category select re-queries per budget) and the note fills verbatim.
  // Setters only - no DOM, so the render-adjust below can call it.
  const applyFavoriteFields = (favorite: Favorite) => {
    txForm.setType(favorite.type)
    txForm.setDescription(favorite.description)
    if (favorite.account_id !== null && accounts.some((a) => a.id === favorite.account_id)) {
      txForm.handleAccountChange(favorite.account_id)
    }
    if (favorite.budget_id !== null) txForm.setBudgetId(favorite.budget_id)
    if (favorite.category_id !== null && workspaceCategories.some((c) => c.id === favorite.category_id)) {
      txForm.setCategoryId(favorite.category_id)
    }
    txForm.setNote(favorite.note ?? '')
    if (favorite.amount !== null) {
      txForm.setAmount(favorite.amount)
      draftController?.update({ amount: favorite.amount })
    }
  }

  // Chip-tap apply: the field fill plus the follow-up focus - the first
  // empty required field (description if empty, else the amount) through
  // the page's existing focus machinery. Event context, so the DOM focus
  // is direct.
  const applyFavorite = (favorite: Favorite) => {
    applyFavoriteFields(favorite)
    if (favorite.description === '') setFocusTick((n) => n + 1)
    else amountRef.current?.focus()
  }

  // Save-as-favorite prompt: snapshot the form's current values. The name
  // seeds from the description (the prompt's editable field).
  const openFavoritePrompt = () => {
    const account = txForm.accountId !== null ? accounts.find((a) => a.id === txForm.accountId) : undefined
    const category = txForm.categoryId !== null ? workspaceCategories.find((c) => c.id === txForm.categoryId) : undefined
    setFavoriteDefaults({
      name: txForm.description,
      type: txForm.type === 'income' ? 'income' : 'expense',
      description: txForm.description,
      amount: txForm.amount !== '' ? txForm.amount : null,
      account_id: txForm.accountId,
      account_name: account?.name ?? null,
      category_id: txForm.categoryId,
      category_name: category?.name ?? null,
      note: txForm.note,
    })
  }

  // ?scan=1 (an app-shortcut deep link) seeds the header scan action: focus
  // plus a static highlight ring once the button is actually usable. Read
  // once at mount like every seed param (exact value - garbage reads as
  // unset); nothing on this page writes the URL.
  const [scanSeed] = useState(() => searchParams.get('scan') === '1')
  const [scanInteracted, setScanInteracted] = useState(false)
  const scanButtonRef = useRef<HTMLButtonElement | null>(null)
  const scanFocusDoneRef = useRef(false)
  // The scan focus steal blurs the autofocused amount input on its way to
  // the header button; a programmatic blur is not a user blur and must not
  // latch the amount's error display against the pristine value.
  const scanStealRef = useRef(false)

  // The scan action is usable once the copy gates have resolved, extraction
  // is enabled, and a receipt target exists (not transfer mode) - the focus
  // and highlight conditions of the header button.
  // The scanner being offline does not disable it: the photo is stored first.
  const scanEnabled = copyKnown && copyTransferKnown && extractionEnabled && !isTransfer
  const scanHighlighted = scanSeed && !scanInteracted && scanEnabled

  // One-shot focus. If the button never becomes usable (transfer seeded,
  // extraction off), the amount input's autoFocus
  // stands - silent degrade, no error path. The file chooser itself always
  // waits for the user's tap (browser policy).
  useEffect(() => {
    if (!scanSeed || scanFocusDoneRef.current || !scanEnabled) return
    scanFocusDoneRef.current = true
    // Arm the one-shot blur suppression only when the amount input really
    // holds focus (touch mounts nothing autofocused, so no blur will fire).
    scanStealRef.current = document.activeElement === amountRef.current
    scanButtonRef.current?.focus()
  }, [scanSeed, scanEnabled])

  const clearScanHint = () => setScanInteracted(true)

  // Seed-apply amount focus, one commit after the apply: the favorite fill
  // runs during render (the adjust below), so it cannot touch the DOM
  // there. Fires once; only when the description arm did not take the
  // focus (the adjust bumps the fields chain's tick for that arm).
  useEffect(() => {
    if (!seedFocusAmount || seedFocusDoneRef.current) return
    seedFocusDoneRef.current = true
    amountRef.current?.focus()
  }, [seedFocusAmount])

  // Viewers (and, defense-in-depth, workspace-less mounts - MainLayout already
  // swaps children for its no-workspace message) never see this form. Held
  // through the workspace-loading window so a legitimate member is not bounced
  // by an unresolved role.
  if (!workspaceLoading && (!workspace || !canWrite)) {
    return <Navigate to="/" replace />
  }

  // Back navigation. React Router's history state carries the stack index
  // (idx); idx > 0 means an in-app entry exists to go back to. A direct load
  // or refresh of /new sits at idx 0 - falling back to the transactions list
  // keeps Back-like closes working from a deep link.
  const navigateBack = () => {
    if (window.history.state?.idx > 0) navigate(-1)
    else navigate('/transactions', { replace: true })
  }

  const activeForm = isTransfer ? transferForm : txForm
  // Only the visible flavor gates the unsaved-changes confirm: the hidden
  // flavor keeps its mounted state across switches (the hidden class
  // preserves it), and counting it made a clean visible form confirm
  // whenever seeding machinery had converged the hidden one after its
  // snapshot.
  const dirty = activeForm.isDirty

  const handleClose = () => {
    if (dirty) setConfirmOpen(true)
    else navigateBack()
  }

  // Notice Discard: drop the stored draft and re-seed BOTH hooks to a fresh
  // create state (the nonce bump re-runs their create seeding with
  // values=null; amount/date re-land on the shared rows through the hooks'
  // upward reporting). The segment is page-owned - reset it here.
  const handleDraftDiscard = () => {
    draftController?.clear()
    setDraftConsumed(true)
    setReseedNonce((n) => n + 1)
    setSharedType('expense')
    // Fresh form, fresh error timing (mirrors save-and-add-another).
    setShowAllErrors(false)
    setAmountTouched(false)
    amountInteractedRef.current = false
  }

  // After a failed submit, show every error and focus the first invalid
  // field: the shared amount row is page-owned (focus it directly), the
  // rest live inside the hosted field component (bump its tick).
  const reportFailedSubmit = () => {
    setShowAllErrors(true)
    if (isTransfer) {
      if (transferForm.errors.fromAmount && !transferForm.errors.from && !transferForm.errors.to) {
        amountRef.current?.focus()
      } else if (transferForm.errors.from || transferForm.errors.to || transferForm.errors.person || transferForm.errors.toAmount) {
        setFocusTick((n) => n + 1)
      }
    } else if (txForm.errors.description) {
      // Description precedes amount in the chain.
      setFocusTick((n) => n + 1)
    } else if (txForm.errors.amount) {
      amountRef.current?.focus()
    } else if (Object.keys(txForm.errors).length > 0) {
      setFocusTick((n) => n + 1)
    }
  }

  const handleSave = async () => {
    // After a submit attempt every later blur counts; the error display
    // itself rides showAllErrors until the next reset.
    amountInteractedRef.current = true
    setSavingAction('save')
    const { ok } = await activeForm.submit()
    setSavingAction(null)
    if (ok) {
      draftController?.clear()
      setDraftConsumed(true)
      navigateBack()
    } else reportFailedSubmit()
  }

  const handleSaveAndAddAnother = async () => {
    amountInteractedRef.current = true
    setSavingAction('another')
    const { ok } = await activeForm.submit()
    setSavingAction(null)
    if (ok) {
      // Clear BEFORE resetForAnother: the reset's raw setters must not race
      // a pending write; the controller's own latest resets, so fresh edits
      // start a new draft.
      draftController?.clear()
      setDraftConsumed(true)
      if (isTransfer) transferForm.resetForAnother()
      else txForm.resetForAnother()
      // Fresh form, fresh error timing: the next session's errors wait
      // for their own blur or submit.
      setShowAllErrors(false)
      setAmountTouched(false)
      amountInteractedRef.current = false
      // The fields stay mounted across saves, so no mount-time autofocus
      // refires - refocus the shared amount input by ref.
      amountRef.current?.focus()
    } else reportFailedSubmit()
  }

  // A receipt produces a transaction, not a transfer: no scan action in
  // transfer mode.
  const scanButton = extractionEnabled && !isTransfer && (
    <ScanReceiptButton
      buttonRef={scanButtonRef}
      highlighted={scanHighlighted}
      onInteract={clearScanHint}
    />
  )

  const savePending = savingAction !== null || activeForm.isSaving

  // Copy-seed arrival gate: hold the form (fields AND footer) until ?copy=
  // or ?copy_transfer= resolves. The page keeps no saved-defaults
  // machinery - this hold is the only gate.
  if (!copyKnown || !copyTransferKnown) {
    return (
      <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
        <FormPage title={t('newTransaction')} onClose={handleClose}>
          <div className="space-y-3 pt-2" aria-hidden="true">
            <div className="h-8 bg-surface-muted rounded-sm animate-pulse" />
            <div className="h-20 bg-surface-muted rounded-sm animate-pulse" />
          </div>
        </FormPage>
      </div>
    )
  }

  // Copy-seed assert for the lifted amount. On a mount whose copy cache is
  // already warm, both form hooks seed during the same render pass: the
  // transaction hook reports the copied amount upward through the shared
  // seam, then the always-mounted transfer hook's create seeding reports ''
  // after it, and the last queued write wins - the lifted amount would start
  // empty, after which the hooks' downward adjust clobbers their own seeded
  // value. Re-asserting the copy amount here runs after both hooks, so this
  // write owns the queue. Fires once per copy source object (warm mount or
  // fetch resolution) and never again, so user edits and the reset after
  // save-and-add-another are never re-applied.
  if (seededCopy !== copySource) {
    setSeededCopy(copySource)
    setSharedAmount(copySource?.amount ?? '')
    // The always-mounted transfer flavor cannot learn this seed through
    // its downward compare in time: on a cold copy mount its snapshot is
    // taken before the fetch resolves, and the compare would converge one
    // render later, reading as user work. seedAmount lands the copy
    // amount as its value AND its isDirty baseline in this pass. Only a
    // real copy source pushes: with none, the shared row belongs to the
    // hooks' own create seeding and the draft restore below, and a blind
    // '' write would clobber a restored draft amount.
    if (copySource !== null) transferForm.seedAmount(copySource.amount)
  }
  // No transfer twin of this assert, deliberately. The transaction copy
  // seed needs it because it writes a NON-empty amount into the shared
  // row while the always-mounted transfer hook's create seeding queues
  // '' after it. The transfer repeat seeding itself CLEARS amounts and
  // re-dates (both hooks queue '' and today's date - identical values,
  // order irrelevant), so there is nothing to re-assert.

  // Open-settle re-assert of the copy seed. On a cold direct load the
  // workspace query can resolve AFTER the copy fetch: the assert above
  // then runs while both form hooks are still closed, and when the
  // workspace lands both hooks flip open in one render and re-seed - the
  // transaction hook reports the copied amount upward, then the
  // always-mounted transfer hook's create seeding reports '' after it,
  // and the last queued write wins, emptying the copied amount. The
  // transaction hook's downward compare then drags its own seeded amount
  // down to '' as well, which its snapshot reads as user work - a
  // missing amount and a false dirty from one ordering hole. This adjust
  // runs in that same render body, after both hooks, so its write queues
  // last and owns the queue (the same argument the assert above makes
  // for the same-render case). Latched on the open flag itself, it fires
  // once per false-to-true settle: refetches and the save-and-add-another
  // reset never flip the flag, and with no copy source the guard fails,
  // leaving the shared row to the hooks' create seeding and the draft
  // restore.
  if (seededOnOpen !== txHooksOpen) {
    setSeededOnOpen(txHooksOpen)
    if (txHooksOpen && copySource !== null) {
      setSharedAmount(copySource.amount)
      transferForm.seedAmount(copySource.amount)
    }
  }

  // Draft-restore assert for the lifted rows: re-assert the draft's
  // amount/date/type after both hooks have seeded, so this write owns the
  // shared-row queue (the transfer hook's create seeding queues ''/today
  // last). Fires once per restored draft object. Explicit params beat the
  // draft: ?type= owns the segment, and both hooks seed ?date= over the
  // draft's date themselves.
  if (!draftSeeded && restoredDraft !== null) {
    setDraftSeeded(true)
    const dv = restoredDraft.values
    if (dv.amount !== undefined) setSharedAmount(dv.amount)
    if (initialDate === null && dv.date !== undefined) setSharedDate(dv.date)
    if (typeParam === null && dv.type !== undefined) setSharedType(dv.type)
  }

  // ?favorite= seed apply (render-adjust, the sanctioned shape - the fill
  // is a batch of setters, not an effect's): waits for the favorites list
  // AND the account/category pools to succeed, so a favorite whose
  // references are still valid is never dropped by an unloaded list. The
  // latch consumes the seed whether or not it applied (a garbage or deleted
  // id degrades to plain create, the ?copy= contract, and a later segment
  // switch must not re-run it). Transfer mode skips the fill itself - a
  // favorite fills an expense/income record - but stays consumed.
  if (favoriteSeedId !== null && seededFavoriteId !== favoriteSeedId && favoritesLoaded && accountsLoaded && workspaceCategoriesLoaded) {
    setSeededFavoriteId(favoriteSeedId)
    const seeded = favorites.find((f) => f.id === favoriteSeedId)
    if (seeded !== undefined && !isTransfer) {
      applyFavoriteFields(seeded)
      // The URL-seeded fill is a seeding pass, not user work: re-baseline
      // the fields it wrote so a pure deep-link open reads clean (Back
      // closes without the unsaved-changes confirm). The chip-tap path
      // (applyFavorite) skips this - a tap IS user work and must still
      // confirm. The patch mirrors exactly what applyFavoriteFields
      // wrote, guards included (a stale account or category is skipped
      // by the fill, so that field keeps its baseline) and derived bits
      // included (the currency follows the account, the budget follows
      // the category - the same rules the setters apply internally, so
      // the category's budget wins over the favorite's).
      const seedAccount =
        seeded.account_id !== null ? accounts.find((a) => a.id === seeded.account_id) : undefined
      const seedCategory =
        seeded.category_id !== null ? workspaceCategories.find((c) => c.id === seeded.category_id) : undefined
      txForm.rebaselineSeed({
        type: seeded.type,
        description: seeded.description,
        note: seeded.note ?? '',
        ...(seeded.amount !== null ? { amount: seeded.amount } : {}),
        ...(seedAccount !== undefined
          ? { accountId: seedAccount.id, currencyCode: seedAccount.currency_code }
          : {}),
        ...(seedCategory !== undefined
          ? { categoryId: seeded.category_id, budgetId: seedCategory.budget_id }
          : seeded.budget_id !== null
            ? { budgetId: seeded.budget_id }
            : {}),
      })
      if (seeded.description === '') setFocusTick((n) => n + 1)
      else setSeedFocusAmount(true)
    }
  }

  // Hoisted labels and errors (aliased-t calls must not render inline).
  const amountSentLabel = tTransfers('fields.amountSent', { code: transferForm.fromAccount?.currency_code ?? '' })
  const transferAmountLabel = tTransfers('fields.amount')
  const amountLabel = isTransfer
    ? transferForm.crossCurrency
      ? amountSentLabel
      : transferAmountLabel
    : txForm.type === 'adjustment'
      ? t('form.deltaAmountLabel')
      : t('form.amountLabel')
  const activeAmountError = isTransfer ? transferForm.errors.fromAmount : txForm.errors.amount
  const amountError =
    activeAmountError !== undefined && (amountTouched || showAllErrors) ? activeAmountError : undefined
  // The chosen suggestion's last amount as a muted text button. Fills the
  // amount ONLY on tap - never automatic. Byte-equivalent copy of the one
  // in components/transactions/TransactionFormFields.tsx (two consumers;
  // extract at the third). The transfer flavor never shows it: only the
  // transaction hook tracks suggestions.
  const lastAmount = txForm.lastAmountHint
  const txLastAmountHint =
    !isTransfer && lastAmount !== null ? (
      <button
        type="button"
        onClick={() => txForm.setAmount(lastAmount)}
        className="mt-1 inline-flex items-center gap-1 text-xs text-text-muted hover:text-text transition-colors touch-hit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus rounded-sm"
      >
        {t('form.lastAmountLabel')}{' '}
        <span className="font-mono font-medium tabular-nums">{formatAmount(lastAmount)}</span>
      </button>
    ) : undefined
  const saveLabel = isTransfer ? t('form.saveTransfer') : t('form.saveTransaction')
  // The secondary action agrees in gender with the noun beside it: the
  // transactions label is feminine in pl/uk ("kolejną" transakcję), the
  // transfers label masculine ("kolejny" przelew).
  const saveAndAddAnotherLabel = isTransfer ? tTransfers('record.saveAndAddAnother') : t('form.saveAndAddAnother')

  return (
    <>
      <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
        <FormPage
          title={t('newTransaction')}
          onClose={handleClose}
          headerAction={scanButton}
          footer={
            // Phone (<sm): stacked full-width buttons - two side-by-side labels
            // overflow at 375px in the longer locales. Primary last = nearest
            // the thumb, still inside the sticky, keyboard-aware footer.
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={handleSaveAndAddAnother}
                disabled={savePending}
                className={`${secondaryButtonClass} max-sm:w-full inline-flex items-center justify-center gap-1.5`}
              >
                {savingAction === 'another' ? (
                  <>
                    <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                    {t('form.saving')}
                  </>
                ) : (
                  saveAndAddAnotherLabel
                )}
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={savePending}
                className={`${primaryButtonClass} max-sm:w-full inline-flex items-center justify-center gap-1.5`}
              >
                {savingAction === 'save' ? (
                  <>
                    <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                    {t('form.saving')}
                  </>
                ) : (
                  saveLabel
                )}
              </button>
            </div>
          }
        >
          {/* Shared rows: the type/amount/date controls sit above both form
              flavors, so switching type keeps amount and date. */}
          <div className="space-y-4">
            {/* Restored-draft notice: one line, info icon + text + Discard.
                flex-wrap is load-bearing - the longer locales must wrap at
                375px, never overflow. No dismissal X and no modal: the row
                disappears once the draft is saved or discarded. */}
            {restoredDraft !== null && !draftConsumed && (
              <div className="flex flex-wrap items-center gap-x-2 bg-surface border border-border rounded-sm px-3 py-2 text-xs text-text">
                <Info size={13} strokeWidth={1.5} aria-hidden="true" className="text-text-muted" />
                <span>{t('draft.restored')}</span>
                <button
                  type="button"
                  onClick={handleDraftDiscard}
                  className="ml-auto text-xs text-text-muted hover:text-text transition-colors touch-hit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus rounded-sm"
                >
                  {t('draft.discard')}
                </button>
              </div>
            )}
            {/* Favorite quick fills: tap fills the form (the amount only when
                the favorite carries one). Never in transfer mode; the
                component itself renders nothing while the list is empty or
                still loading. */}
            {!isTransfer && <FavoriteChips favorites={favorites} onApply={applyFavorite} />}
            <div>
              <label className={labelClass}>{t('form.typeLabel')}</label>
              <SegmentedControl
                value={sharedType}
                onChange={(v) => {
                  setSharedType(v)
                  draftController?.update({ type: v })
                  // The transaction hook keeps its own type state (it also
                  // holds 'adjustment', which is not a page segment - the
                  // More-details switch owns it). Push segment picks into
                  // it in the handler.
                  if (v !== 'transfer') {
                    txForm.setType(v)
                    // Suggestions are per-type: the panel stays closed
                    // until the new type's list arrives and the user
                    // interacts again.
                    txForm.setHighlighted(-1)
                    txForm.setSuggestionsOpen(false)
                  }
                }}
                // Disabled while the More-details adjustment switch is on,
                // mirroring the in-form control's rule; the segment keeps
                // showing the selected expense/income value (no
                // non-matching radiogroup state).
                disabled={txForm.type === 'adjustment'}
                aria-label={t('form.typeAria')}
                options={[
                  { value: 'expense', label: t('type.expense') },
                  { value: 'income', label: t('type.income'), tone: 'positive' },
                  { value: 'transfer', label: t('type.transfer') },
                ]}
              />
            </div>

            <AmountField
              id="new-amount"
              label={amountLabel}
              value={sharedAmount}
              onChange={(v) => {
                // User typing arm for the touched latch: only real input
                // events reach this prop - machinery seeds, favorite fills
                // and hint taps report upward to the raw state setter.
                amountInteractedRef.current = true
                setSharedAmount(v)
                draftController?.update({ amount: v })
              }}
              signPrefix={isTransfer ? '' : txForm.type === 'income' ? '+' : txForm.type === 'adjustment' ? '' : '-'}
              error={amountError}
              hint={txLastAmountHint}
              inputRef={amountRef}
              autoFocus={!isTouch}
              onBlur={() => {
                // Swallow exactly the blur the scan focus steal fires.
                if (scanStealRef.current) {
                  scanStealRef.current = false
                  return
                }
                // A window or browser-chrome switch blurs the input without
                // the user doing anything here: hasFocus is false exactly
                // while focus sits outside the document.
                if (!document.hasFocus()) return
                // An untouched field has no invalid blur to latch - the
                // error waits for typing or a submit.
                if (!amountInteractedRef.current) return
                setAmountTouched(true)
              }}
            />

            <div>
              <label className={labelClass}>{t('form.dateLabel')}</label>
              <DateQuickPick
                value={sharedDate}
                onChange={(v) => {
                  setSharedDate(v)
                  draftController?.update({ date: v })
                }}
              />
            </div>

            {/* Both field flavors stay mounted; the hidden CLASS preserves
                their state (disclosure latches, touched flags, focus)
                across type switches. */}
            <div className={isTransfer ? 'hidden' : 'space-y-4'}>
              {/* Keyed on the hook's session key per the fields component's
                  host contract: a session change remounts it (local-state
                  reset + fresh autofocus). On this page the session is fixed
                  per mount, so the fields stay mounted across "Save and add
                  another". */}
              <TransactionFormFields
                key={txForm.sessionKey}
                form={txForm}
                sharedFields
                showAllErrors={showAllErrors}
                focusInvalidTick={focusTick}
                onSaveFavorite={openFavoritePrompt}
              />
            </div>
            <div className={!isTransfer ? 'hidden' : ''}>
              {/* Keyed on the hook's session key per the fields component's
                  host contract (mirrors TransactionFormFields): a draft
                  Discard re-seed remounts it - local-state reset + fresh
                  autofocus. */}
              <TransferFormFields key={transferForm.sessionKey} form={transferForm} showAllErrors={showAllErrors} focusInvalidTick={focusTick} />
            </div>
          </div>
        </FormPage>
      </div>

      <ConfirmDialog
        isOpen={confirmOpen}
        title={t('unsavedChanges.title')}
        message={t('unsavedChanges.message')}
        confirmLabel={t('unsavedChanges.discard')}
        destructive
        onConfirm={() => {
          setConfirmOpen(false)
          // Discarding the unsaved changes discards the draft too - the
          // user just declared this form's values unwanted.
          draftController?.clear()
          navigateBack()
        }}
        onCancel={() => setConfirmOpen(false)}
      />

      {/* Save-as-favorite prompt: mount-per-use, the snapshot state IS the
          open state; the null gap between opens unmounts and re-seeds. */}
      {favoriteDefaults !== null && (
        <FavoriteFormModal defaults={favoriteDefaults} onClose={() => setFavoriteDefaults(null)} />
      )}
    </>
  )
}
