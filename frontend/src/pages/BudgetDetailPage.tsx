import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Link, useParams, useSearchParams, useNavigate } from 'react-router-dom'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { Archive, AlertCircle, ArrowDown, ArrowUp, Bookmark, BookmarkPlus, CalendarRange, ChevronLeft, ChevronRight, Copy, Merge, MoreHorizontal, Pencil, Pin, PinOff, Plus, Settings, Trash2, Undo2 } from 'lucide-react'
import { Trans, useTranslation } from 'react-i18next'
import { budgetsApi, reportsApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import type { Category, CategoryMergeRecord, CategoryMergeResult, Period, PeriodRange } from '../types'
import type { Bookmark as BookmarkModel } from '../types'
import { useBookmarks } from '../hooks/useBookmarks'
import { useIsTouch } from '../hooks/useBreakpoint'
import { useBudgets, useEnabledCurrencies } from '../hooks/useDomain'
import { MAX_PINNED_CATEGORIES, usePinnedCategoryIds } from '../hooks/useWorkspaceSettings'
import { useHorizontalStepDrag } from '../hooks/useHorizontalStepDrag'
import { usePermissions } from '../hooks/usePermissions'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { displayPeriodName, formatAmount, formatPeriodRange, subtractAmounts, sumAmounts } from '../utils/format'
import { activeCurrencyCodes } from '../utils/currencies'
import { sortByCategoryOrder } from '../utils/categorySelect'
import { getApiErrorMessage } from '../utils/errors'
import { normalizeAmountInput, parseAmountNumber } from '../utils/amountInput'
import { intParam } from '../utils/params'
import { elapsedShare } from '../utils/budgetPace'
import { todayIsoDate } from '../utils/dates'
import Modal from '../components/common/Modal'
import Select from '../components/common/Select'
import ActionSheet, { type ActionSheetAction } from '../components/common/ActionSheet'
import OverflowMenu, { OVERFLOW_TRIGGER_CLASS } from '../components/common/OverflowMenu'
import ConfirmDialog from '../components/common/ConfirmDialog'
import Disclosure from '../components/common/Disclosure'
import ArchivedBadge from '../components/common/ArchivedBadge'
import NotFoundState from '../components/common/NotFoundState'
import IconColorPicker, { recordGlyph } from '../components/common/IconColorPicker'
import UndoToast from '../components/common/UndoToast'
import EmptyState from '../components/common/EmptyState'
import PeriodFormModal from '../components/modals/budgets/PeriodFormModal'
import BookmarkFormModal from '../components/modals/bookmarks/BookmarkFormModal'
import CategoryMergeSheet from '../components/categories/CategoryMergeSheet'
import CategoryDeleteSheet from '../components/categories/CategoryDeleteSheet'
import BudgetBar from '../components/budgets/BudgetBar'
import BudgetCategoryList from '../components/budgets/BudgetCategoryList'
import BudgetOutsideLines from '../components/budgets/BudgetOutsideLines'
import BudgetSummaryCard from '../components/budgets/BudgetSummaryCard'
import PeriodPicker from '../components/budgets/PeriodPicker'
import PageHeader from '../components/layout/PageHeader'
import { STICKY_FOOTER_BAND_CLASS, STICKY_FOOTER_PHONE_BOTTOM_CLASS } from '../components/layout/bottomNavClearance'
import { chevronButtonClass, controlHeightClass, inputClass, labelClass, primaryButtonClass, secondaryButtonClass, stepButtonClass } from '../components/common/formStyles'

/** The day after an ISO date, as an ISO date (local, no TZ shifts). */
function nextDayIso(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const next = new Date(y, m - 1, d + 1)
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`
}

/** Draft key: one planned figure per category and currency. */
const planKey = (categoryId: number, currencyCode: string) => `${categoryId}:${currencyCode}`

/** Canonical compare form for changed-row detection: the wire shape with
 *  trailing fraction zeros stripped, so a retyped whole number ('150')
 *  equals its loaded form ('150.00') and cosmetic retypes fire no PUT.
 *  '' is the clear gesture - it compares as '0', the API's no-plan value.
 *  null = unparseable draft (counts as changed; Save blocks on it). */
const canonicalAmount = (raw: string): string | null => {
  const normalized = raw === '' ? '0' : normalizeAmountInput(raw)
  if (normalized === null) return null
  return normalized.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
}

/** The period nearest today from a newest-first sorted list: the newest
 * period that has already started, or - when every period starts in the
 * future - the oldest one (the soonest to begin). Only an empty list returns
 * undefined. "Nearest today" is what "current" means when the server cannot
 * derive one: opening on the NEWEST period strands the user on a far-future
 * plan while an in-flight (or already ended) period sits unselected. */
function nearestPeriod(periods: Period[]): Period | undefined {
  const today = todayIsoDate()
  return periods.find((p) => p.start_date <= today) ?? periods[periods.length - 1]
}

// Last-viewed currency per budget: applied on mount / budget switch, never
// mid-session. Distinct key from any other stored preference.
const currencyViewKey = (budgetId: number) => `owlgarth_currency_view:${budgetId}`
function loadStoredCurrencyView(budgetId: number): string | null {
  try {
    const value = localStorage.getItem(currencyViewKey(budgetId))
    return typeof value === 'string' && value ? value : null
  } catch {
    return null
  }
}

// Desktop ledger row order per budget: applied on mount / budget switch,
// never mid-session. Same stored-preference shape as the currency view
// above - distinct key from any other stored preference. Unknown, missing
// or garbage values clamp to the default (attention-first), so a stale or
// hand-edited value can never blank the order control. localStorage only -
// never the URL: the page's URL contract is frozen to ?period= /
// ?currency=, and the order choice is a per-budget convenience, not a
// shareable view.
type RowOrder = 'attention' | 'natural'
const budgetOrderKey = (budgetId: number) => `owlgarth_budget_order:${budgetId}`
function loadStoredBudgetOrder(budgetId: number): RowOrder {
  try {
    return localStorage.getItem(budgetOrderKey(budgetId)) === 'natural' ? 'natural' : 'attention'
  } catch {
    return 'attention'
  }
}

/** Currency-strip chip number classes: mono figure, active-currency
 *  emphasis, summary-refetch shimmer. A module-level helper so the class
 *  fragments are built outside JSX expression containers (styling, never
 *  UI text). */
const stripNumberClass = (isActive: boolean, summaryLoading: boolean): string =>
  `font-mono text-xs font-medium tabular-nums${isActive ? ' text-text' : ''}${summaryLoading ? ' animate-pulse' : ''}`

/** Attention status for one ledger row, shared by the desktop chips and
 *  the attention-first order: over = spent more than planned (exact cents
 *  via subtractAmounts - the group boundary is a status claim, not a
 *  display rounding), near limit = 75% and up but not over, else ok. pct
 *  is display-only float math, same register as the currency strip's meter
 *  fill, and deliberately NOT the strip's 95% split - this is the row
 *  status the phone cards (BudgetCategoryList) already use. */
type RowStatus = 'over' | 'near' | 'ok'
function attentionOf(planned: string, actual: string): { status: RowStatus; pct: number } {
  const plannedNum = parseAmountNumber(planned) ?? 0
  const actualNum = parseAmountNumber(actual) ?? 0
  // Exact sign check: subtractAmounts never returns '-0.00', so a leading
  // minus is exactly "actual below planned" and '0.00' is "equal".
  const diff = subtractAmounts(actual, planned)
  const pct = plannedNum > 0 ? (actualNum / plannedNum) * 100 : actualNum > 0 ? Number.POSITIVE_INFINITY : 0
  if (!diff.startsWith('-') && diff !== '0.00') return { status: 'over', pct }
  if (pct >= 75) return { status: 'near', pct }
  return { status: 'ok', pct }
}

const ATTENTION_RANK: Record<RowStatus, number> = { over: 0, near: 1, ok: 2 }

/** Status chips in the sticky category cell: status never relies on color
 *  alone - the word carries it. Bordered rectangular shape per the page's
 *  own currency chip, never a pill. Over = text-negative-text; Near limit wears
 *  the warning text token. whitespace-nowrap keeps the chip's sentence on
 *  one line inside its border - the ledger scrolls horizontally instead of
 *  wrapping mid-phrase. */
const statusChipBase =
  'inline-flex items-center px-2 py-0.5 border rounded-sm font-mono text-[10px] font-medium uppercase tracking-wider select-none whitespace-nowrap shrink-0'
const statusOverChipClass = `${statusChipBase} text-negative-text border-negative/20 bg-negative-bg`
const statusNearChipClass = `${statusChipBase} text-warning-text bg-surface border-border`

/** Link-register action button for the provenance line and the future-
 *  period remove affordance: muted text that darkens (or reddens, for the
 *  destructive remove) on hover, touch-hit expanded area, visible focus
 *  ring - the merge-into button's register. */
const provenanceActionClass = (danger = false): string =>
  `inline-flex items-center gap-1 text-xs text-text-muted transition-colors touch-hit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ${danger ? 'hover:text-negative' : 'hover:text-text'}`

/** Exact above-zero test on a money string: the exact helpers never emit
 *  '-0.00', so this sign-and-zero check is exact cents, not a display
 *  rounding. Decides the scheduled cell's link and to-pay line. */
function isAboveZero(amount: string): boolean {
  const diff = subtractAmounts(amount, '0')
  return !diff.startsWith('-') && diff !== '0.00'
}

/** Exact non-zero test on a money string: subtractAmounts against zero,
 *  false only at exact '0.00' - any sign counts. Decides whether an
 *  archived category still holds money in the viewed period. */
function isNonZero(amount: string): boolean {
  return subtractAmounts(amount, '0') !== '0.00'
}

/** Status of a budget category row: over = spent more than planned, near =
 *  75% or more of plan without going over, else on track. Structural twin
 *  of BudgetCategoryCardRow['status'] - no cross-file type import. */
type CategoryStatus = 'over' | 'near' | 'onTrack'

export default function BudgetDetailPage() {
  const { t } = useTranslation('budgets')
  const { t: tCommon } = useTranslation('common')
  const { t: tBookmarks } = useTranslation('bookmarks')
  const { id } = useParams<{ id: string }>()
  const budgetId = Number(id)
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { canWrite, canManageAccounts } = usePermissions()
  const { data: currencies = [] } = useEnabledCurrencies()
  // The workspace's saved default budget and the active list decide the
  // main-budget test for the income line below: until a default is saved,
  // the first active budget shows as main (the same display fallback the
  // budget list and the Home widget render).
  const { workspace } = useWorkspace()
  const { data: budgets = [] } = useBudgets(false)

  // A garbage id sends no request (enabled gate); the not-found branch
  // below covers it.
  const validId = Number.isInteger(budgetId) && budgetId > 0
  const { data: budget, isError: budgetError } = useQuery({
    queryKey: wsKey(workspace?.id, ['budget', budgetId]),
    queryFn: () => budgetsApi.get(budgetId),
    enabled: validId,
  })
  const { data: periods = [], isSuccess: periodsLoaded } = useQuery({
    queryKey: wsKey(workspace?.id, ['periods', budgetId]),
    queryFn: () => budgetsApi.listPeriods(budgetId),
    // Cross-tab convergence - same rationale as the useDomain list hooks.
    refetchOnWindowFocus: 'always',
  })
  const { data: bookmarks = [] } = useBookmarks()

  const [periodId, setPeriodId] = useState<number | null>(null)

  // ?period= deep-link seed, as a latest-ref. The sync effect MUST stay
  // declared BEFORE the [budgetId] reset effect below: React runs effects in
  // declaration order, so on mount and on budget-to-budget navigation the
  // ref already holds the NEW URL's value when the reset effect reads it
  // (declared after, it would read the previous URL's value: deep links
  // wiped on mount, the old budget's period id seeded on budget switches).
  // The useRef initializer covers the very first read; render-time ref
  // WRITES are illegal under react-hooks/refs - this effect-synced shape is
  // the sanctioned one.
  const periodParamRef = useRef<number | null>(intParam(searchParams, 'period'))
  useEffect(() => {
    periodParamRef.current = intParam(searchParams, 'period')
  }, [searchParams])

  // ?currency= deep-link seed (budget bookmarks), as a latest-ref - same
  // shape and same declaration constraint as periodParamRef above: the sync
  // effect must run before the [budgetId] reset effect below, so on mount
  // and on budget-to-budget navigation the ref already holds the NEW URL's
  // value when the reset seeds the view currency from it.
  const currencyParamRef = useRef<string | null>(searchParams.get('currency'))
  useEffect(() => {
    currencyParamRef.current = searchParams.get('currency')
  }, [searchParams])

  // Default to the current period (materialize it lazily on load). The
  // enabled gate must wait for the budget to LOAD, not just be non-custom:
  // on the first render(s) budget is undefined, `undefined !== 'custom'` is
  // true, and custom-cadence budgets fire a doomed GET periods/current ->
  // 400 -> console error noise on every visit to an empty custom budget.
  const { data: currentPeriod, isSuccess: currentPeriodLoaded, isError: currentPeriodError } = useQuery({
    queryKey: wsKey(workspace?.id, ['current-period', budgetId]),
    queryFn: () => budgetsApi.currentPeriod(budgetId),
    enabled: budget != null && budget.cadence !== 'custom',
    retry: false,
  })
  // The periods list is a plain GET, newest first - it beats the lazily
  // materialized current-period fetch, so the materialized current period
  // (not periods[0], the NEWEST) owns the default and planners don't open on
  // a future period. Custom cadence has no derived current period, so there
  // the list is all there is. A terminal ERROR also counts as "known":
  // retry:false makes one failed request (backend restart mid-visit, network
  // blip) final for this mount, so gating on success alone left the picker
  // on its placeholder forever with a perfectly good periods list behind it.
  const currentPeriodKnown = budget?.cadence === 'custom' || currentPeriodLoaded || currentPeriodError

  // Archived-inclusive under the SAME key: one query feeds the active rows,
  // the archived group and the merge targets, and every existing
  // invalidation of the key keeps working. Active-only consumers filter
  // is_archived at their own derivation.
  const { data: categories = [] } = useQuery({
    queryKey: wsKey(workspace?.id, ['categories', budgetId]),
    queryFn: () => budgetsApi.listCategories(budgetId, true),
  })
  const activeCategories = useMemo(() => categories.filter((c) => !c.is_archived), [categories])
  const archivedCategories = useMemo(() => categories.filter((c) => c.is_archived), [categories])

  const allPeriods = useMemo(() => {
    const map = new Map<number, Period>()
    periods.forEach((p) => map.set(p.id, p))
    if (currentPeriod) map.set(currentPeriod.id, currentPeriod)
    return Array.from(map.values()).sort((a, b) => (a.start_date < b.start_date ? 1 : -1))
  }, [periods, currentPeriod])

  // Latest allPeriods, as a latest-ref (same shape as periodParamRef below):
  // the [budgetId] reset effect's guarded period seed needs to know whether
  // the id it is about to clear belongs to THIS budget, but naming allPeriods
  // in that effect's deps would re-run the whole reset - including its
  // viewCurrency seed - on every periods refetch. Ref reads are exempt from
  // exhaustive-deps; this sync effect's body is only the ref write. Declared
  // before the reset effect, so on every commit the ref is fresh when the
  // reset reads it (effects run in declaration order).
  const allPeriodsRef = useRef(allPeriods)
  useEffect(() => {
    allPeriodsRef.current = allPeriods
  }, [allPeriods])

  // Summary gate (declared after the allPeriods memo - TDZ): on budget-to-
  // budget navigation the [budgetId] reset effect runs one commit later than
  // this render, so periodId still holds the PREVIOUS budget's period for a
  // single render. Without the gate that render fires budgetSummary(B,
  // A_period) -> a transient red 404 in the network tab (the reset then
  // clears the id and the UI recovers, but the stray request is noise).
  // Gating on membership in allPeriods also keeps a garbage ?period= seed
  // from hitting the server at all - the reconcile render-adjust clears it locally.
  // A derived const, not state: zero set-state-in-effect cost.
  const summaryPeriodId = allPeriods.some((p) => p.id === periodId) ? periodId : undefined
  const { data: summary, isLoading: summaryLoading } = useQuery({
    queryKey: wsKey(workspace?.id, ['budget-summary', budgetId, summaryPeriodId]),
    queryFn: () => reportsApi.budgetSummary(budgetId, summaryPeriodId!),
    enabled: summaryPeriodId != null,
  })

  // Default the selection and reconcile URL seeds - a render-time adjust
  // (guarded setState during render), not an effect: the branches settle
  // BEFORE the commit instead of one render after it. Plain code, not a
  // hook: it reads only values declared above (periodId, currentPeriod,
  // currentPeriodKnown, allPeriods, periodsLoaded) and every branch
  // invalidates its own guard on the immediate re-render, so it cannot
  // loop. The [budgetId] reset effect below still runs its functional
  // setPeriodId after this render, so a seeded ?period= still beats this
  // auto-pick when react-query cache makes currentPeriod available in the
  // first commit.
  if (periodId === null && currentPeriod) {
    setPeriodId(currentPeriod.id)
  } else if (periodId === null && currentPeriodKnown) {
    // No materialized current period (custom cadence, or the current-period
    // query failed terminally): fall back to the period nearest today, so a
    // period is ALWAYS selected whenever one exists - an idle picker reads
    // as a dead page. Only a genuinely empty periods list leaves periodId
    // null (the empty-state copy covers it).
    const nearest = nearestPeriod(allPeriods)
    if (nearest) setPeriodId(nearest.id)
  } else if (periodId !== null && periodsLoaded && currentPeriodKnown && !allPeriods.some((p) => p.id === periodId)) {
    // Reconcile: a seeded ?period= that no authoritative list contains (typo,
    // stale bookmark, another budget's id) clears so the auto-pick branches
    // above take over. periodsLoaded + currentPeriodKnown gate the "the list
    // is authoritative" premise: for non-custom budgets a VALID seed may
    // equal the lazily-materialized current period that is not in the periods
    // list yet - clearing before currentPeriodKnown would transiently wipe a
    // valid seed while the two queries race. Never writes the URL
    // (user-initiated writes only).
    setPeriodId(null)
  }

  // URL write side - event handlers and mutation callbacks ONLY (picker
  // onChange, goToPeriod, deletePeriod). Functional setSearchParams preserves
  // any other params (same shape as createUpdateParams in utils/params.ts);
  // replace keeps selections out of history. The auto-pick and reconcile
  // branches above NEVER write.
  const writePeriodParam = (id: number | null) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (id === null) next.delete('period')
        else next.set('period', String(id))
        return next
      },
      { replace: true },
    )
  }
  // selectPeriod lives with the other switch handlers below the edit-plan
  // derivation: its unsaved-changes guard reads that state, and this file
  // keeps every callee declared before its callers.

  // Edit-plan mode: the page owns every piece of edit state; the category
  // list and the desktop table only render what they are given. Sits above
  // the [budgetId] reset effect because that effect clears it.
  const [editOpen, setEditOpen] = useState(false)
  // Raw draft strings keyed by `${categoryId}:${currencyCode}`. Seeded once
  // at edit-mode entry from the loaded planned values of the viewed
  // currency; a key present = that row renders an input. The value type
  // admits undefined so lookups can be compared against it (a missing key
  // IS "no input"); nothing ever stores undefined.
  const [planDrafts, setPlanDrafts] = useState<Record<string, string | undefined>>({})
  // Server error per row key, shown inline under a failed row's input.
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const [isSavingPlan, setIsSavingPlan] = useState(false)
  // The deferred action behind the discard-changes confirm: either a plain
  // exit (Cancel clicked) or exit-then-switch (period/currency change).
  const [discardConfirm, setDiscardConfirm] = useState<{ message: string; proceed: () => void } | null>(null)

  // Category management, launched from each category row's own menu (one
  // visible trigger per row - no hover, no pre-selection): rename (one
  // field, the stored name selected on open), merge (the row's category is
  // the SOURCE that goes away; the dialog picks the target that keeps the
  // history), archive with Undo, and delete (on every row's menu, archive
  // staying the suggested first action ahead of it; the delete sheet shows
  // what happens to the category's rows and plans before the destructive
  // button enables, and can hand them to the merge sheet instead). One
  // shared invalidation set: a category state change ripples into the
  // ledger, every category picker, transaction and planned rows and
  // reports.
  const invalidateCategories = () => {
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['categories', budgetId]) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['workspace-categories']) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-summary', budgetId]) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-history', budgetId]) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['transactions']) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['planned']) })
  }

  const archiveCategory = useMutation({
    mutationFn: ({ id, archived }: { id: number; archived: boolean; undo?: boolean }) =>
      budgetsApi.setCategoryArchive(budgetId, id, archived),
    onSuccess: (_category, { id, archived, undo }) => {
      invalidateCategories()
      if (archived) {
        // Reversible, so no confirm - same window, id derivation and
        // dismissal as the account archive toast (pages/AccountPage.tsx).
        const toastId = `category-archived-${id}`
        toast.success(
          <UndoToast
            message={t('detail.catArchived')}
            onUndo={() => {
              toast.dismiss(toastId)
              archiveCategory.mutate({ id, archived: false, undo: true })
            }}
          />,
          { duration: 5000, id: toastId },
        )
        return
      }
      if (!undo) toast.success(t('detail.catRestored'))
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('detail.catUpdateFailed'))),
  })

  // Rename flow: the row's category. The opener seeds the draft with the
  // stored name (and the stored icon/color), so every open starts from it.
  const [renaming, setRenaming] = useState<Category | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameIcon, setRenameIcon] = useState<string | null>(null)
  // The rename form's id: the pinned footer's submit button associates with
  // the form through it, because the footer slot renders outside the form
  // element that wraps the fields. Enter in the field still submits.
  const renameFormId = useId()
  const [renameColor, setRenameColor] = useState<string | null>(null)
  const [renameError, setRenameError] = useState<string | null>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const renameCategory = useMutation({
    mutationFn: ({ id, name, icon, color }: { id: number; name: string; icon: string | null; color: string | null }) =>
      budgetsApi.updateCategory(budgetId, id, { name, icon, color }),
    onSuccess: () => {
      invalidateCategories()
      toast.success(t('detail.renamed'))
      setRenaming(null)
    },
    // One field, so the prompt owns its error display: the server's
    // sentence goes under the input and focus returns to it. No toast.
    onError: (error) => {
      setRenameError(getApiErrorMessage(error, t('detail.renameFailed')))
      nameInputRef.current?.focus()
    },
  })

  // The stored name is already stripped, and the server treats a case-only
  // change as a real rename, so the compare is exact. The appearance pair
  // joins the unchanged check: the prompt saves all three fields together,
  // so an icon-only or color-only change must still enable Save.
  const trimmedRename = renameDraft.trim()
  const renameUnchanged =
    renaming !== null &&
    trimmedRename === renaming.name &&
    renameIcon === (renaming.icon ?? null) &&
    renameColor === (renaming.color ?? null)

  const openRename = (category: Category) => {
    setRenameDraft(category.name)
    setRenameIcon(category.icon ?? null)
    setRenameColor(category.color ?? null)
    setRenameError(null)
    setRenaming(category)
  }

  const closeRename = () => setRenaming(null)

  const handleSubmitRename = (e: React.FormEvent) => {
    e.preventDefault()
    if (renameCategory.isPending || renaming === null || trimmedRename === '' || renameUnchanged) return
    renameCategory.mutate({ id: renaming.id, name: trimmedRename, icon: renameIcon, color: renameColor })
  }

  // The overlay hook focuses its panel right after mount and keeps whatever
  // was focused before as the element to restore on close. An autofocus
  // attribute would run first and make this input that element, so the
  // focus comes one macrotask later, after the hook has captured the
  // trigger. The callback identity is stable on purpose: an inline one
  // re-attaches on every render and would re-select the whole text after
  // each keystroke. The prompt has one field, so the keyboard is wanted
  // on touch too, unlike the forms that autofocus only under a fine pointer.
  const attachNameInput = useCallback((el: HTMLInputElement | null) => {
    nameInputRef.current = el
    if (el) setTimeout(() => { el.focus(); el.select() }, 0)
  }, [])

  // Merge flow: the row's category whose menu opened the sheet - the
  // SOURCE that goes away. The sheet itself picks the target that keeps
  // the history; null = closed (the sheet mounts per use, so its target
  // selection and preview re-seed on every open).
  const [merging, setMerging] = useState<Category | null>(null)

  // Undo of a category merge (the notice's Undo button and the kept
  // category's menu entry both land here): the source category is
  // recreated with its rows and plans, and the undo record is consumed.
  // An expired record fails with the server's own translated sentence.
  const undoCategoryMerge = useMutation({
    mutationFn: (mergeId: number) => budgetsApi.undoCategoryMerge(budgetId, mergeId),
    onSuccess: (restored) => {
      invalidateCategories()
      // The consumed record must leave the kept category's menu listing.
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['category-merges', budgetId]) })
      toast.success(t('detail.mergeUndone', { name: restored.name }))
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('detail.mergeUndoFailed'))),
  })

  // The sheet's success seam: the shared category invalidations, the undo
  // notice (10 seconds - a merge re-points far more rows than the archive
  // toast's 5, so the reversal stays reachable longer), and closing the
  // sheet. The undo record's id comes from the merge response; the kept
  // category's menu carries the same undo from the listings below.
  const handleMergeCompleted = (result: CategoryMergeResult, source: Category) => {
    invalidateCategories()
    // The merges listings are swept per category instead of by the
    // ['category-merges', budgetId] prefix: the merged-away source is still
    // in the cached category list while its refetch is in flight, so a
    // prefix sweep would refetch its listing from an endpoint that 404s
    // now the category is gone. An undo recreates the source and its own
    // onSuccess invalidates the whole family, refreshing the fresh listing.
    categories.forEach((c) => {
      if (c.id === source.id) return
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['category-merges', budgetId, c.id]) })
    })
    // The source category stops existing - drop its Home pin with it.
    removeCategoryPins(source.id)
    const toastId = `category-merged-${result.id}`
    toast.success(
      <UndoToast
        message={t('detail.mergedInto', { source: source.name, target: result.name })}
        onUndo={() => {
          toast.dismiss(toastId)
          undoCategoryMerge.mutate(result.merge_id)
        }}
      />,
      { duration: 10000, id: toastId },
    )
    setMerging(null)
  }

  // Undoable merges into each category, one small cached listing per
  // category (the kept category's "Undo merge" menu entry). Entries come
  // back empty for every category that was not a recent merge target, and
  // the shared prefix invalidation above refetches them after a merge or
  // an undo. Writers only: the undo is a write, so other roles never
  // fetch the listings.
  const mergeListings = useQueries({
    queries: categories.map((c) => ({
      queryKey: wsKey(workspace?.id, ['category-merges', budgetId, c.id]),
      queryFn: () => budgetsApi.listCategoryMerges(budgetId, c.id),
      enabled: canWrite,
    })),
  })
  const mergesByCategoryId = new Map<number, CategoryMergeRecord[]>()
  categories.forEach((c, i) => {
    const entries = mergeListings[i]?.data
    if (entries && entries.length > 0) mergesByCategoryId.set(c.id, entries)
  })

  // The kept category's undo entries, one per undoable merge into it, in
  // the listing's own newest-first order.
  const undoMergeActions = (categoryId: number): ActionSheetAction[] =>
    (mergesByCategoryId.get(categoryId) ?? []).map((record) => ({
      label: t('detail.rowUndoMerge', { name: record.source_name }),
      icon: Undo2,
      onSelect: () => undoCategoryMerge.mutate(record.id),
    }))

  // Home pins (personal member settings - every role manages its own):
  // the row menu's Pin/Unpin entry and the cleanup when a pinned category
  // is deleted or merged away. `pinsReady` gates the menu entry until the
  // settings blob is loaded - a pin action composed from an unloaded blob
  // would echo null sections over the saved layout.
  const { ready: pinsReady, pinnedIds, togglePin, removePin } = usePinnedCategoryIds()

  // Delete flow: the row's category whose menu opened the sheet; null =
  // closed (the sheet mounts per use, so its usage query re-seeds on every
  // open). The sheet owns the delete call and its failure toast; the page
  // owns the aftermath - the shared category invalidations, the success
  // toast, and closing the sheet.
  const [deletingCategory, setDeletingCategory] = useState<Category | null>(null)
  // A deleted (or merged-away) category must not keep its Home pin: the
  // cleanup rides the same success seam, removing the id from the
  // personal pins list. A failed cleanup stays silent - the residue is
  // invisible (the Home widget renders only categories the period's
  // summary still explains), and the delete it accompanies succeeded.
  const removeCategoryPins = (categoryId: number) => {
    removePin(categoryId).catch(() => {
      // Pin residue after a successful delete/merge; invisible until
      // cleaned up by the next write.
    })
  }
  const handleDeleteCompleted = () => {
    invalidateCategories()
    if (deletingCategory != null) removeCategoryPins(deletingCategory.id)
    toast.success(t('detail.catDeleted'))
    setDeletingCategory(null)
  }

  // Reorder an active category one slot among the active rows: the server
  // swaps with the nearest unarchived neighbor, so archived rows never
  // move. No money or membership changes, but the new order rides inside
  // every cached category row (ledger and pickers alike), so the shared
  // invalidation runs; the refetched list is the feedback - no success
  // toast.
  const moveCategory = useMutation({
    mutationFn: ({ id, direction }: { id: number; direction: 'up' | 'down' }) =>
      budgetsApi.moveCategory(budgetId, id, direction),
    onSuccess: () => {
      invalidateCategories()
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('detail.moveFailed'))),
  })

  // Touch host for a row's menu: the ActionSheet. Fine pointers open the
  // anchored OverflowMenu instead (each trigger renders its own). Also gates
  // the period-step drag below. Collapsed state of the archived group under
  // the ledger.
  const isCoarse = useIsTouch()
  const [rowActionCategory, setRowActionCategory] = useState<Category | null>(null)
  const [archivedOpen, setArchivedOpen] = useState(false)

  // One actions array per row feeds both surfaces: the fine-pointer
  // OverflowMenu and the touch ActionSheet. Both close before running (an
  // action can safely open a modal or confirm dialog). Move entries exist
  // only on active rows (archived rows keep their menu) and disable at the
  // active list's boundaries instead of disappearing, so the menu shape
  // does not shift with the row's position.
  const rowActions = (category: Category): ActionSheetAction[] => {
    const activeIndex = activeCategories.findIndex((c) => c.id === category.id)
    const pinned = pinnedIds.includes(category.id)
    return [
      { label: t('detail.rowRename'), icon: Pencil, onSelect: () => openRename(category) },
      // Home pin: one entry whose label flips - personal member settings,
      // so every role sees it. The entry appears only once the settings
      // blob is loaded (see pinsReady above) and disables at the four-pin
      // cap instead of disappearing, so the menu shape does not shift
      // with the row's state (the move entries' rule).
      ...(pinsReady
        ? [
            {
              label: pinned ? t('detail.rowUnpin') : t('detail.rowPin'),
              icon: pinned ? PinOff : Pin,
              disabled: !pinned && pinnedIds.length >= MAX_PINNED_CATEGORIES,
              onSelect: () =>
                togglePin(category.id).catch((error) =>
                  toast.error(getApiErrorMessage(error, t('detail.pinFailed'))),
                ),
            },
          ]
        : []),
      ...(category.is_archived
        ? []
        : [
            {
              label: t('detail.moveUp'),
              icon: ArrowUp,
              disabled: activeIndex <= 0,
              onSelect: () => moveCategory.mutate({ id: category.id, direction: 'up' }),
            },
            {
              label: t('detail.moveDown'),
              icon: ArrowDown,
              disabled: activeIndex >= activeCategories.length - 1,
              onSelect: () => moveCategory.mutate({ id: category.id, direction: 'down' }),
            },
          ]),
      // Merge into: offered only while another active category exists to
      // receive the rows (the delete sheet's hasMoveTargets predicate) -
      // with no other active category the sheet would open an empty
      // target list.
      ...(activeCategories.some((c) => c.id !== category.id)
        ? [
            {
              label: t('detail.rowMergeInto'),
              icon: Merge,
              onSelect: () => setMerging(category),
            },
          ]
        : []),
      ...undoMergeActions(category.id),
      {
        label: category.is_archived ? t('detail.rowRestore') : t('detail.rowArchive'),
        icon: Archive,
        onSelect: () => archiveCategory.mutate({ id: category.id, archived: !category.is_archived }),
      },
      // Delete sits last on every row's menu - active rows too (archiving
      // stays the suggested first action ahead of it). The menu shape does
      // not shift with the row's position, matching the move entries above.
      {
        label: t('detail.rowDelete'),
        icon: Trash2,
        destructive: true,
        onSelect: () => setDeletingCategory(category),
      },
    ]
  }

  // One visible menu trigger per row: fine pointers open the anchored menu,
  // touch opens the row's ActionSheet. floating renders the panel beside the
  // trigger instead of anchored inside it - the ledger's sticky category
  // cell clips its overflow, which would cut an anchored panel off.
  const rowMenuControls = (category: Category, floating = false) =>
    isCoarse ? (
      <button
        type="button"
        onClick={() => setRowActionCategory(category)}
        aria-label={t('detail.rowMenuAria', { name: category.name })}
        className={OVERFLOW_TRIGGER_CLASS}
      >
        <MoreHorizontal size={16} strokeWidth={1.5} aria-hidden="true" />
      </button>
    ) : (
      <OverflowMenu label={t('detail.rowMenuAria', { name: category.name })} actions={rowActions(category)} floating={floating} />
    )

  // Plan provenance operations: the viewed period is a pristine copy
  // (plan_copied_from set) and the two gestures reset that plan. Both are
  // admin-gated server-side, like the period delete above. One confirmation
  // each; both refresh the queries the provenance line and the summary read,
  // so the line tracks the server's link (an edit breaks it, a copy
  // re-points it) instead of a local flag.
  const [clearPlanConfirmOpen, setClearPlanConfirmOpen] = useState(false)
  const [copyPlanOpen, setCopyPlanOpen] = useState(false)
  const [copyPlanSourceId, setCopyPlanSourceId] = useState<number | null>(null)
  const invalidateAfterPlanOp = () => {
    // The period list and the lazily materialized current period BOTH feed
    // allPeriods (the current-period cache entry wins for its id), so both
    // must refetch for the provenance fields to update.
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['periods', budgetId]) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['current-period', budgetId]) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-summary', budgetId]) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-history', budgetId]) })
  }
  const clearPlan = useMutation({
    mutationFn: () => budgetsApi.clearPlan(budgetId, periodId!),
    onSuccess: () => {
      invalidateAfterPlanOp()
      toast.success(t('detail.planCleared'))
      setClearPlanConfirmOpen(false)
    },
    onError: (error) => {
      // Destructive confirm with nothing to correct: close on error too.
      toast.error(getApiErrorMessage(error, t('detail.planClearFailed')))
      setClearPlanConfirmOpen(false)
    },
  })
  const copyPlan = useMutation({
    mutationFn: (fromPeriodId: number) => budgetsApi.copyPlan(budgetId, periodId!, fromPeriodId),
    onSuccess: () => {
      invalidateAfterPlanOp()
      toast.success(t('detail.planCopied'))
      setCopyPlanOpen(false)
      setCopyPlanSourceId(null)
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('detail.planCopyFailed'))),
  })

  // Custom-cadence period management. `nonce` forces a keyed remount of
  // PeriodFormModal per open session so its lazy state initializers re-run -
  // edit prefill and add-mode defaults with zero open-effects.
  const [periodModal, setPeriodModal] = useState<{ mode: 'add' | 'edit'; period: Period | null; nonce: number } | null>(null)
  const [deletingPeriod, setDeletingPeriod] = useState<Period | null>(null)
  // Bookmark modal (mount-per-use). The open state carries the session mode
  // latched at click time from the derived match, because the modal derives
  // its submit path from props on every render: a mid-open list refetch can
  // flip the live match, and a render-site ternary would swap a mounted form
  // between create and edit mid-session. Latching freezes the session; the
  // close-then-reopen remount re-seeds the form either way (the header button
  // stays the only opener, so a null state always renders between sessions).
  const [bookmarkModal, setBookmarkModal] =
    useState<{ mode: 'create' } | { mode: 'edit'; bookmark: BookmarkModel } | null>(null)
  const openPeriodModal = (mode: 'add' | 'edit', period: Period | null = null) =>
    setPeriodModal({ mode, period, nonce: Date.now() })

  const deletePeriod = useMutation({
    mutationFn: (id: number) => budgetsApi.deletePeriod(budgetId, id),
    onSuccess: async (_result, deletedId) => {
      // Await the periods refetch BEFORE clearing the selection: the null-picker
      // render-adjust (above) picks from whatever list it sees - picking
      // from a stale list could re-select the just-deleted id (ghost periodId →
      // selectedPeriod null → dead page). After the await, the re-render reads
      // the fresh cache.
      await queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['periods', budgetId]) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-summary', budgetId]) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-history', budgetId]) })
      toast.success(t('detail.periodDeleted'))
      if (deletedId === periodId) {
        // Param clear is safe here: mutation onSuccess is a callback, not an
        // effect - no lint cost, and the awaited refetch above guarantees the
        // auto-pick re-selects from the fresh list (not the just-deleted id).
        setPeriodId(null)
        writePeriodParam(null)
      }
      setDeletingPeriod(null)
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, t('detail.deletePeriodFailed')))
      setDeletingPeriod(null)
    },
  })

  // Apply-forward prompt state: latched by savePlan after a clean save when
  // later periods exist. `categoryIds` are the categories whose rows were
  // just saved - exactly what apply-forward copies into the later periods.
  const [applyForwardAsk, setApplyForwardAsk] = useState<{ categoryIds: number[] } | null>(null)
  const applyForward = useMutation({
    mutationFn: (categoryIds: number[]) => budgetsApi.applyPlanForward(budgetId, periodId!, categoryIds),
    onSuccess: () => {
      // Later periods' plans and provenance changed: the family-prefix
      // summary invalidation covers every period's summary entry.
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-summary', budgetId]) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['periods', budgetId]) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-history', budgetId]) })
      toast.success(t('detail.appliedForward'))
      setApplyForwardAsk(null)
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, t('detail.applyForwardFailed')))
      setApplyForwardAsk(null)
    },
  })

  const selectedPeriod = allPeriods.find((p) => p.id === periodId) ?? null
  const todayIso = todayIsoDate()
  const isPast = !!selectedPeriod && selectedPeriod.end_date < todayIso
  const isFuture = !!selectedPeriod && selectedPeriod.start_date > todayIso
  // The tick and the pace words read the same "today" as the two flags above,
  // so a period this page calls past or future never carries a tick.
  const paceElapsed = selectedPeriod ? elapsedShare(selectedPeriod, todayIso) : null
  // Current and future periods are editable; past periods are immutable history.
  const canEditPlan = canWrite && !!periodId && !isPast

  // Chronological navigation; stepping past the newest period previews the
  // next one (goToPeriod below) - only the preview's Plan button creates it.
  const ascPeriods = useMemo(
    () => [...allPeriods].sort((a, b) => (a.start_date < b.start_date ? -1 : 1)),
    [allPeriods],
  )
  const selectedIdx = ascPeriods.findIndex((p) => p.id === periodId)
  const canPlanAhead = budget?.cadence !== 'custom'
  // Next-period preview: stepping past the newest period fetches the
  // derived range (GET /periods/next) and shows it - no period is created
  // from stepping, no matter how often the arrow is pressed. The preview
  // holds while the selection stays on the newest period; every switch
  // handler closes it. null = closed.
  const [nextPreview, setNextPreview] = useState<PeriodRange | null>(null)
  const [isPlanningNext, setIsPlanningNext] = useState(false)
  // While the preview is open the stepper is parked past the newest period:
  // the back chevron must stay reachable (a single-period budget has
  // selectedIdx 0 and no real previous period) to close it.
  const hasPrev = nextPreview != null || selectedIdx > 0
  const hasNext = selectedIdx >= 0 && (selectedIdx < ascPeriods.length - 1 || canPlanAhead)
  // Copy-from-another-period affordance (the header's period tool row):
  // admins only, hidden while plan edits are open (a copy would race the
  // open drafts), on past periods (immutable history, like edit-plan) and
  // while the next-period preview is open (a copy would target the viewed
  // period, not the previewed one the user is looking at).
  const canCopyPlan = canManageAccounts && !editOpen && !isPast && !nextPreview

  // The periods AFTER the viewed one, in chronological order. Drives the
  // apply-forward prompt (same later-period definition as the backend's
  // apply_forward: start_date strictly after this period's start).
  const laterPeriods = selectedIdx >= 0 ? ascPeriods.slice(selectedIdx + 1) : []
  // Prompt message body: the names, up to three, with a translated count
  // for the rest. Names are persisted data (displayPeriodName), so the
  // message composes around them instead of interpolating them into one
  // long translated sentence.
  const shownLaterPeriods = laterPeriods.slice(0, 3).map((p) => displayPeriodName(p))
  const restLaterPeriods = laterPeriods.length - shownLaterPeriods.length
  const laterPeriodsLabel =
    restLaterPeriods > 0
      ? `${shownLaterPeriods.join(', ')} ${t('detail.applyForwardMore', { count: restLaterPeriods })}`
      : shownLaterPeriods.join(', ')

  // goToPeriod lives with the other switch handlers below the edit-plan
  // derivation (same unsaved-changes guard); isPlanningNext state stays
  // here - the chevrons' disabled logic below reads it.

  // The summary endpoint returns items name-ordered; the categories'
  // stored display order is applied at this one derivation so every
  // consumer of `items` sees the same order the category pickers show.
  const items = useMemo(() => sortByCategoryOrder(summary?.items ?? [], categories), [summary, categories])

  // Currency carousel: one currency's Planned/Actual/Remaining at a time.
  // Tracked by code, not index, so the view survives a period change; when the
  // selected currency isn't present in the new period, fall back to the first.
  // Sits above the [budgetId] reset effect because that effect seeds it - the
  // compiler lint forbids an effect reaching a setter declared later.
  const [viewCurrency, setViewCurrency] = useState<string | null>(null)

  // Last-viewed-currency seed, as a latest-ref (same shape as periodParamRef
  // above): the sync effect runs before the [budgetId] reset effect below,
  // so the ref holds THIS budget's stored code when the reset reads it. The
  // ref indirection also keeps the opaque localStorage read out of the reset
  // effect - reading it there re-trips the set-state-in-effect lint.
  const storedViewRef = useRef<string | null>(loadStoredCurrencyView(budgetId))
  useEffect(() => {
    storedViewRef.current = loadStoredCurrencyView(budgetId)
  }, [budgetId])

  // Desktop row order: "Needs attention first" (default) or the natural
  // category order. The phone list grouping is its own order and never
  // reads this. Same latest-ref shape as storedViewRef directly above: the
  // sync effect must run BEFORE the [budgetId] reset effect below, so on
  // mount and budget-to-budget navigation the ref already holds THIS
  // budget's stored order when the reset seeds from it.
  const [rowOrder, setRowOrder] = useState<RowOrder>('attention')
  const storedOrderRef = useRef<RowOrder>(loadStoredBudgetOrder(budgetId))
  useEffect(() => {
    storedOrderRef.current = loadStoredBudgetOrder(budgetId)
  }, [budgetId])

  // Budget→budget navigation (CommandPalette) re-renders this page with a new
  // budgetId. Reset the other per-budget state too, or the summary query runs
  // budgetSummary(B, A_period) → 404 → every row silently renders 0s. Kept in
  // this same effect (not a new one) so the set-state-in-effect warning count
  // stays put - the rule flags once per effect, not per call.
  useEffect(() => {
    // Re-open the budget on the ?currency= deep-link seed (budget bookmark),
    // else its last-viewed currency. The seed writes neither the URL nor
    // localStorage - selectCurrency keeps owning persistence - and a stale
    // code resolves at render: the active-index derivation below falls back
    // to index 0 (first configured) when the code is absent.
    // (Local const: a setState argument coalescing two ref reads directly
    // trips set-state-in-effect, while a single ref read or a seeded local
    // passes - the ref-write-only sync effects keep this seed lint-quiet.)
    const seededCurrency = currencyParamRef.current ?? storedViewRef.current
    setViewCurrency(seededCurrency)
    // Seed from ?period= (deep link / reload) instead of resetting to null.
    // The ref-sync effect declared above has already run for this commit, so
    // the ref holds THIS URL's value (null when no param). Sanctioned
    // extension of an already-flagged effect - no new warning.
    //
    // FUNCTIONAL and membership-guarded: with a warm react-query cache
    // (navigate list -> budget -> back -> budget) currentPeriod is already
    // available on the first commit, so the auto-pick effect above has queued
    // this budget's current period in this same flush - a bare
    // setPeriodId(null) (no URL param) would coalesce over it, and since
    // periodId renders null both before and after, no dep ever changes: the
    // auto-pick never re-runs and the picker strands on its placeholder. The
    // guard keeps a same-flush pick that belongs to THIS budget, clears only
    // ids from another budget (live budget-to-budget navigation), and still
    // lets an explicit ?period= seed win outright.
    setPeriodId((prev) => {
      const seeded = periodParamRef.current
      if (seeded != null) return seeded
      return prev != null && allPeriodsRef.current.some((p) => p.id === prev) ? prev : null
    })
    // The next-period preview is per-budget transient state; a preview from
    // the previous budget must never survive the navigation. Same effect,
    // zero new set-state-in-effect cost (the rule flags once per effect).
    setNextPreview(null)
    // Edit mode is per-budget-session state; a draft map from the previous
    // budget must never survive the navigation. Same effect, zero new
    // set-state-in-effect cost (the rule flags once per effect).
    setEditOpen(false)
    setPlanDrafts({})
    setRowErrors({})
    // Re-open on this budget's stored desktop row order (attention-first
    // when nothing is stored). A single ref read as the setState argument
    // stays lint-quiet - the same bailout storedViewRef's seed relies on.
    setRowOrder(storedOrderRef.current)
  }, [budgetId])

  // Currency column groups: the budget's configured currencies in stored
  // order (first = default view), with data-only codes (money present in
  // the summary but not configured) appended after in enabled-currency
  // creation order (primary first) - stray money stays visible. The
  // configured set is never empty, so the first code is always known.
  const activeCurrencies = useMemo(
    () => activeCurrencyCodes(budget?.currency_codes ?? [], items, currencies.map((c) => c.code)),
    [items, currencies, budget],
  )
  const multiCurrency = activeCurrencies.length > 1
  // The header chip renders only when a single currency is active - with
  // multiple currencies the per-currency strip above the table owns
  // switching, so the header row is gone entirely. Still gated on the budget
  // and the enabled-currency list being known; before that, the codes
  // themselves are unknown.
  const showCurrencyBand = budget != null && currencies.length > 0

  const currencyIdx = viewCurrency ? Math.max(0, activeCurrencies.indexOf(viewCurrency)) : 0
  const activeCurrency = activeCurrencies[currencyIdx]

  // The list's last row adds a category: a name plus an optional plan for
  // the viewed period. Enter adds and keeps the row for the next one - the
  // fields clear on success and the row itself never unmounts, so focus
  // stays in the name field. The plan writes through the same per-period
  // PUT as Edit plan; a failed plan write toasts while the category
  // creation still succeeds (the durable result returns; the plan can be
  // set from Edit plan). Sits below the activeCurrency derivation because
  // the plan write names the viewed currency.
  const [newCategoryName, setNewCategoryName] = useState('')
  const [newCategoryPlan, setNewCategoryPlan] = useState('')
  const addCategory = useMutation({
    mutationFn: async () => {
      const category = await budgetsApi.createCategory(budgetId, { name: newCategoryName.trim() })
      const planDraft = newCategoryPlan.trim()
      if (planDraft !== '' && periodId != null) {
        try {
          await budgetsApi.setCategoryBudget(budgetId, periodId, {
            category_id: category.id,
            currency_code: activeCurrency,
            amount: normalizeAmountInput(planDraft)!,
          })
        } catch (error) {
          // The category itself exists; name the recovery location instead
          // of failing the whole add.
          toast.error(getApiErrorMessage(error, t('detail.setAmountFailed')))
        }
      }
      return category
    },
    onSuccess: () => {
      invalidateCategories()
      setNewCategoryName('')
      setNewCategoryPlan('')
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('detail.addCategoryFailed'))),
  })

  const handleAddCategory = () => {
    if (addCategory.isPending) return
    if (newCategoryName.trim() === '') return
    const planDraft = newCategoryPlan.trim()
    // Same shared toast as Edit plan's invalid-draft guard.
    if (planDraft !== '' && normalizeAmountInput(planDraft) === null) return toast.error(tCommon('validation.amountInvalid'))
    addCategory.mutate()
  }

  // An archived category joins the ledger rows when the viewed period
  // still holds its money: the summary item for the viewed currency
  // carries a non-zero figure in any column (plan, spending or
  // scheduled). With nothing there it stays hidden - the collapsed
  // archived group below the ledger keeps listing every archived
  // category regardless.
  const archivedRowVisible = (c: Category): boolean => {
    const item = items.find((i) => i.category_id === c.id && i.currency_code === activeCurrency)
    return item != null && (isNonZero(item.planned) || isNonZero(item.actual) || isNonZero(item.scheduled))
  }

  // Rows: one per active category, plus every archived one the predicate
  // above admits, with planned/actual/remaining plus the scheduled
  // figures for the currency currently shown (total, unpaid part, total
  // and still-unpaid item counts, earliest pending item and latest paid
  // date - the phone cards' scheduled line reads the last four). Sits
  // above the switch handlers and the edit-plan derivation, both of
  // which read it.
  const rows = [...activeCategories, ...archivedCategories.filter(archivedRowVisible)]
    .map((c) => {
      const item = items.find((i) => i.category_id === c.id && i.currency_code === activeCurrency)
      return {
        category: c,
        planned: item?.planned ?? '0',
        actual: item?.actual ?? '0',
        remaining: item?.remaining ?? '0',
        scheduled: item?.scheduled ?? '0',
        scheduled_pending: item?.scheduled_pending ?? '0',
        scheduled_count: item?.scheduled_count ?? 0,
        scheduled_pending_count: item?.scheduled_pending_count ?? 0,
        next_scheduled: item?.next_scheduled ?? null,
        last_paid_date: item?.last_paid_date ?? null,
      }
    })

  // Desktop tbody order: attention-first reorders the DESKTOP tbody only -
  // the phone list groups on its own, and the tfoot totals are
  // order-independent exact sums. Over rows first, then near limit,
  // percent descending inside each; ok rows after in natural order
  // (Array#sort is stable, so returning 0 for same-rank rows preserves
  // it). Reordering is safe mid-edit-plan: drafts are keyed by category
  // id, not by row position. Plain derivation, not a memo - rows is a
  // fresh array every render, so a memo dep on it would trip the
  // dependencies-change-every-render lint for nothing.
  // Archived-with-money rows trail in BOTH orders: they are not part of
  // the period's plan - they surface only because money from before the
  // archive still sits in it - and they render muted without attention
  // chips, so interleaving them among over/near rows would muddle both
  // the plan's shape and the muted read (the phone list mirrors this
  // with its trailing archived group).
  const archivedLast = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
    a.category.is_archived === b.category.is_archived ? 0 : a.category.is_archived ? 1 : -1
  const orderedRows =
    rowOrder === 'attention'
      ? rows
          .map((row) => ({ row, attention: attentionOf(row.planned, row.actual) }))
          .sort((a, b) => {
            const archived = archivedLast(a.row, b.row)
            if (archived !== 0) return archived
            const ra = ATTENTION_RANK[a.attention.status]
            const rb = ATTENTION_RANK[b.attention.status]
            if (ra !== rb) return ra - rb
            return ra === ATTENTION_RANK.ok ? 0 : b.attention.pct - a.attention.pct
          })
          .map((entry) => entry.row)
      : [...rows].sort(archivedLast)

  // Rows whose draft differs from the loaded planned value (normalized
  // compare; an invalid draft counts as changed). Order follows rows, so
  // the sequential save and its per-row outcomes are deterministic.
  const changedRows = rows.filter(({ category, planned }) => {
    const draft = planDrafts[planKey(category.id, activeCurrency)]
    if (draft === undefined) return false
    const a = canonicalAmount(draft)
    const b = canonicalAmount(planned)
    return a === null || b === null ? draft !== planned : a !== b
  })
  const changedCount = changedRows.length
  // A non-empty draft that cannot normalize blocks Save (shared validation
  // toast, same behavior the old single-cell editor had).
  const hasInvalidDraft = rows.some(({ category }) => {
    const draft = planDrafts[planKey(category.id, activeCurrency)]
    return draft !== undefined && draft !== '' && normalizeAmountInput(draft) === null
  })

  // Per-row "Use {{amount}}" offers, keyed like the drafts map: present
  // only while the row holds a draft, its scheduled total is above zero
  // and the draft differs from that total (canonical compare, so a plan
  // already equal to its scheduled total offers nothing - Use can never
  // create a no-op changed row). The value is the exact wire string the
  // button fills the draft with; the labels format it for display. The
  // phone cards read the same map, so both tiers offer from one seam.
  const scheduledOffers = Object.fromEntries(
    rows.flatMap((row): [string, string][] => {
      const key = planKey(row.category.id, activeCurrency)
      const draft = planDrafts[key]
      if (draft === undefined || !isAboveZero(row.scheduled)) return []
      const a = canonicalAmount(draft)
      const b = canonicalAmount(row.scheduled)
      // Same normalized-compare shape as changedRows: an unparseable side
      // falls back to the exact strings (a wire amount always parses, so
      // b is never null in practice).
      return (a === null || b === null ? draft !== row.scheduled : a !== b) ? [[key, row.scheduled]] : []
    }),
  )

  const exitEditMode = () => {
    setEditOpen(false)
    setPlanDrafts({})
    setRowErrors({})
  }

  // Entry is an event handler (the header button), never an effect: the
  // drafts snapshot the planned values as loaded at click time. Rows added
  // mid-session have no draft and stay read-only until the next entry -
  // the inputs render only for keys present in the map. Archived rows
  // never get one: their figures are read-only here (restoring is the way
  // back into the plan), so seeding them would only dead-key the map.
  const enterEditMode = () => {
    setPlanDrafts(
      Object.fromEntries(
        rows
          .filter(({ category }) => !category.is_archived)
          .map(({ category, planned }) => [planKey(category.id, activeCurrency), planned]),
      ),
    )
    setRowErrors({})
    setEditOpen(true)
  }

  // One confirm dialog, two uses: Cancel-with-changes (discards and exits)
  // and a period/currency switch while dirty (discards, exits, proceeds).
  const requestDiscard = (message: string, proceed: () => void) => setDiscardConfirm({ message, proceed })

  // Setting a draft clears any stale server error on that row.
  const onDraftChange = (key: string, value: string) => {
    setPlanDrafts((prev) => ({ ...prev, [key]: value }))
    setRowErrors((prev) => {
      if (!(key in prev)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  // Currency switch with an unsaved-changes guard: a dirty switch that
  // exited silently would destroy typed drafts with no trace, while a clean
  // switch has nothing to lose - so clean switches exit edit mode without
  // interruption and dirty ones ask via the discard dialog. Covers every
  // entry point (strip chips, keyboard cycling) because they all route
  // through here. Focus stays on the invoking control - no restoration.
  const selectCurrency = (code: string) => {
    if (isSavingPlan) return
    const apply = () => {
      setViewCurrency(code)
      // Remember the switch so the budget re-opens on this currency next visit.
      localStorage.setItem(currencyViewKey(budgetId), code)
    }
    if (!editOpen) return apply()
    if (changedCount === 0) { exitEditMode(); return apply() }
    requestDiscard(t('detail.confirmCancelEdit.message', { count: changedCount }), () => { exitEditMode(); apply() })
  }
  const goToCurrency = (dir: 1 | -1) => {
    const len = activeCurrencies.length
    selectCurrency(activeCurrencies[(currencyIdx + dir + len) % len])
  }

  // Remember the desktop row order so this budget re-opens in it. The
  // stored-preference write is handler-only, mirroring selectCurrency
  // above; the URL is never touched.
  const selectRowOrder = (order: RowOrder) => {
    setRowOrder(order)
    localStorage.setItem(budgetOrderKey(budgetId), order)
  }

  // Period switch (picker selection) with the same unsaved-changes guard.
  // The URL write still happens only from this handler (after any confirm),
  // never from an effect.
  const selectPeriod = (id: number) => {
    if (isSavingPlan) return
    const apply = () => {
      setNextPreview(null)
      setPeriodId(id)
      writePeriodParam(id)
    }
    if (!editOpen) return apply()
    if (changedCount === 0) { exitEditMode(); return apply() }
    requestDiscard(t('detail.confirmCancelEdit.message', { count: changedCount }), () => { exitEditMode(); apply() })
  }

  // Chronological stepper (header chevrons), same guard wrapped around
  // BOTH branches. Forward past the newest period only PREVIEWS the next
  // one: a read-only GET /periods/next, never a create - the period is
  // materialized only when the preview's "Plan ..." button (planNext
  // below) is pressed, so stepping can be repeated any number of times
  // without side effects.
  const goToPeriod = async (dir: 1 | -1) => {
    // isPlanningNext is guarded here, not just on the chevrons' disabled
    // props: a second step (a swipe or the other chevron) while a preview
    // fetch or the materialization is in flight would race it.
    if (selectedIdx < 0 || isSavingPlan || isPlanningNext) return
    const apply = async () => {
      // While the preview is open the stepper is parked past the end: a
      // backward step closes it (the selection already sits on the newest
      // period, so nothing else changes), a forward one is a no-op.
      if (nextPreview) {
        if (dir === 1) return
        setNextPreview(null)
        return
      }
      const target = ascPeriods[selectedIdx + dir]
      if (target) {
        setPeriodId(target.id)
        writePeriodParam(target.id)
        return
      }
      if (dir === 1 && canPlanAhead && selectedPeriod) {
        setIsPlanningNext(true)
        try {
          setNextPreview(await budgetsApi.nextPeriod(budgetId))
        } catch (error) {
          toast.error(getApiErrorMessage(error, t('detail.nextPreviewFailed')))
        } finally {
          setIsPlanningNext(false)
        }
      }
    }
    if (!editOpen) return apply()
    if (changedCount === 0) { exitEditMode(); return apply() }
    requestDiscard(t('detail.confirmCancelEdit.message', { count: changedCount }), () => { exitEditMode(); void apply() })
  }

  // The preview's "Plan {{name}}" button: the ONLY place stepping forward
  // materializes the period, via the same lazy current-period call the
  // stepper used before the preview existed (the server derives the range
  // from the real newest period and copies its plan - the source the
  // button's label names). The fresh periods list carries the new period's
  // plan_copied_from provenance, so the copied-plan line appears on its own.
  const planNext = async () => {
    if (!nextPreview || !selectedPeriod || isPlanningNext || !canWrite) return
    setIsPlanningNext(true)
    try {
      const next = await budgetsApi.currentPeriod(budgetId, nextDayIso(selectedPeriod.end_date))
      await queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['periods', budgetId]) })
      setNextPreview(null)
      setPeriodId(next.id)
      writePeriodParam(next.id)
    } catch (error) {
      toast.error(getApiErrorMessage(error, t('detail.openNextFailed')))
    } finally {
      setIsPlanningNext(false)
    }
  }

  // A horizontal drag on the phone content block (the sm:hidden
  // summary-card + category-cards block below) steps the period through
  // the SAME goToPeriod the header chevrons call, so the URL contract is
  // untouched (writePeriodParam stays the only writer; the auto-pick and
  // reconcile effects never write). Attached ONLY to that named
  // non-scrollable region - never to the currency chip strip or the
  // desktop ledger wrapper, which both scroll horizontally; every
  // horizontally scrollable region on this page is a sibling OUTSIDE the
  // attachment, so a drag on it never reaches this handler and it scrolls
  // natively. The desktop ledger is the max-sm:hidden sibling at >=640,
  // so a coarse-pointer tablet gets no page-swipe target by construction
  // (its content IS the scrollable table; the chevrons remain its
  // controls). pointerCapture is OFF: capture would retarget the cards'
  // and Activity links' taps to the wrapper and break them. A swipe under
  // dirty edit-plan drafts inherits goToPeriod's requestDiscard confirm -
  // the same handler as the chevrons, intended. This page has no row
  // swipes (those live on the Activity lists), so row and page swipes
  // never share a screen.
  const periodStepDrag = useHorizontalStepDrag({
    onStep: (dir) => { void goToPeriod(dir) },
    enabled: isCoarse,
    pointerCapture: false,
  })

  // Save plan: validate before any request, then sequentially PUT only the
  // changed rows of the viewed currency - exact strings end to end (''
  // sends '0', the API's no-plan value; a typed draft sends its normalized
  // string, never a float). Partial failure keeps going: succeeded rows
  // close their inputs, failed rows keep their draft and gain the server
  // error inline, and exactly one toast carries the failed count.
  const savePlan = async () => {
    // Enter in a draft input reaches this like the footer button does;
    // the keyboard path carries no disabled state, so guard the same
    // re-entry the button's disabled prop prevents.
    if (isSavingPlan) return
    if (hasInvalidDraft) return toast.error(tCommon('validation.amountInvalid'))
    setIsSavingPlan(true)
    const failed: { key: string; message: string }[] = []
    const savedKeys: string[] = []
    const savedCategories: number[] = []
    for (const { category } of changedRows) {
      const key = planKey(category.id, activeCurrency)
      const draft = planDrafts[key] ?? ''
      const amount = draft === '' ? '0' : normalizeAmountInput(draft)!
      try {
        await budgetsApi.setCategoryBudget(budgetId, periodId!, {
          category_id: category.id,
          currency_code: activeCurrency,
          amount,
        })
        savedKeys.push(key)
        savedCategories.push(category.id)
      } catch (error) {
        // One inline error per failed row; the toast below fires once.
        failed.push({ key, message: getApiErrorMessage(error, t('detail.setAmountFailed')) })
      }
    }
    // Succeeded rows exit edit mode (their key leaves the drafts map, so
    // the input closes and the refreshed planned value renders); failed
    // rows keep their draft and gain the server error under the input.
    if (savedKeys.length > 0) {
      setPlanDrafts((prev) => {
        const next = { ...prev }
        savedKeys.forEach((key) => delete next[key])
        return next
      })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget-summary', budgetId, periodId]) })
      // The edit breaks the period's copied-plan provenance server-side
      // (plan_copied_from cleared, plan_edited_at stamped); refetch the two
      // period sources so the provenance line disappears with the save.
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['periods', budgetId]) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['current-period', budgetId]) })
    }
    setIsSavingPlan(false)
    if (failed.length > 0) {
      setRowErrors(Object.fromEntries(failed.map((f) => [f.key, f.message])))
      toast.error(t('detail.saveFailedCount', { count: failed.length }))
    } else {
      exitEditMode()
      // Apply-forward prompt (default No): after a CLEAN save of a period
      // that has later periods, offer pushing the saved categories' new
      // amounts into all of them. Admin-gated server-side, so a writer
      // without manage rights is never shown a dead-end prompt; a partial
      // save does not prompt (only categories whose new amounts are stored
      // in this period may be pushed forward).
      if (savedCategories.length > 0 && laterPeriods.length > 0 && canManageAccounts) {
        setApplyForwardAsk({ categoryIds: savedCategories })
      }
    }
  }

  // Footer Cancel: dirty edits ask before being discarded; a clean exit
  // needs no interruption. Never fires while a save is in flight.
  const cancelEdit = () => {
    if (isSavingPlan) return
    if (changedCount === 0) return exitEditMode()
    requestDiscard(t('detail.confirmCancelEdit.message', { count: changedCount }), exitEditMode)
  }

  // Bulk fill from the scheduled totals: every row of the viewed currency
  // whose LOADED planned value is empty (canonical '0') and whose
  // scheduled total is above zero takes that total as its draft - exactly
  // those rows, nothing else. A row whose draft already holds that total
  // (the row's own Use button filled it) is a no-op: it is neither
  // rewritten nor counted, so the toast reports only rows this gesture
  // actually changes. Nothing saves until Save plan.
  const fillEmptyFromScheduled = () => {
    if (isSavingPlan) return
    const fillable = rows.filter(({ category, planned, scheduled }) => {
      const draft = planDrafts[planKey(category.id, activeCurrency)]
      if (draft === undefined) return false
      if (!isAboveZero(scheduled)) return false
      // Wire amounts always canonicalize, so the loaded plan reads '0'
      // for both the no-item default and a stored 0.00.
      if (canonicalAmount(planned) !== '0') return false
      // Same canonical-compare shape as changedRows and scheduledOffers:
      // a draft already at the scheduled total stays out of the count
      // (and out of the rewrite, which would be a no-op).
      const a = canonicalAmount(draft)
      const b = canonicalAmount(scheduled)
      return a === null || b === null ? draft !== scheduled : a !== b
    })
    if (fillable.length === 0) {
      toast(t('detail.fillFromScheduledNone'))
      return
    }
    fillable.forEach(({ category, scheduled }) => onDraftChange(planKey(category.id, activeCurrency), scheduled))
    toast.success(t('detail.filledFromScheduled', { count: fillable.length }))
  }

  // Focus targets of the strip chips, keyed by code (roving tabindex).
  const chipRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  // A budget this page cannot show says so instead of rendering an empty,
  // fully editable page: any terminal error on the budget read (404 is the
  // common case - a foreign or deleted id) replaces the whole page, so no
  // add field, no Manage-categories control and no bookmark button can fire
  // a request. Declared after the last hook so the early return keeps hook
  // order intact; the record pages treat every terminal query error the
  // same way.
  if (!validId || budgetError) {
    return (
      <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
        <PageHeader backTo="/budgets" breadcrumb={t('title')} title={t('budgetFallback')} />
        <NotFoundState linkTo="/budgets" linkLabel={t('backToList')} />
      </div>
    )
  }

  // Keyboard guard: never hijack arrows inside editable controls - the
  // planned-amount editor input must keep its native caret/number behavior.
  const isEditableTarget = (target: EventTarget | null) =>
    target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable="true"]')

  // Strip arrows (roving): select AND move focus; Home/End jump to the ends.
  // stopPropagation so the panel handler below does not double-step.
  const onStripKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return
    const len = activeCurrencies.length
    const idx = activeCurrencies.indexOf(activeCurrency)
    let next: string
    if (e.key === 'Home') next = activeCurrencies[0]
    else if (e.key === 'End') next = activeCurrencies[len - 1]
    else next = activeCurrencies[(idx + (e.key === 'ArrowRight' ? 1 : -1) + len) % len]
    e.preventDefault()
    e.stopPropagation()
    selectCurrency(next)
    chipRefs.current[next]?.focus()
  }

  // Table-region arrows: cycle the view WITHOUT moving focus (focus stays on
  // whatever control the user is on). Skips editable controls (guard above)
  // and the strip, whose own handler stops propagation.
  const onPanelKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    if (!multiCurrency || isEditableTarget(e.target)) return
    e.preventDefault()
    goToCurrency(e.key === 'ArrowRight' ? 1 : -1)
  }

  // Shared between the desktop table header and the mobile card list header
  // (single-currency budgets only - the strip owns switching otherwise). The
  // element is embedded in both places (one copy is always display:none via
  // max-sm:hidden / sm:hidden), so it exists twice in the DOM.
  const currencySwitcher = (
    <span className="inline-flex items-center px-2 py-0.5 border border-border rounded-sm font-mono text-[10px] font-medium uppercase tracking-wider bg-surface text-text-muted select-none">
      {activeCurrency}
    </span>
  )

  // Per-currency totals strip: one jump-chip per active currency, each
  // showing its OWN currency's planned total in its own code - never summed
  // or converted across currencies (a sum without conversion rates is
  // meaningless). The meter under each number encodes spend ratio
  // (actual/planned), not currency identity.
  const totals = summary?.totals ?? {}
  const severityFill = (pct: number) => (pct >= 95 ? 'bg-negative' : pct >= 75 ? 'bg-warning' : 'bg-primary')
  const currencyStrip = multiCurrency && (
    <div
      role="tablist"
      aria-label={t('detail.currencyTablist')}
      onKeyDown={onStripKeyDown}
      className="flex flex-wrap gap-2 mb-3 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:scrollbar-none"
    >
      {/* The chips are buttons; button text changes are not reliably
          announced (buttons must not be live regions), so this visually
          hidden region carries the active code on every switch. */}
      <span className="sr-only" aria-live="polite">{activeCurrency}</span>
      {activeCurrencies.map((code) => {
        const codeTotals = totals[code]
        const planned = codeTotals ? (parseAmountNumber(codeTotals.planned) ?? 0) : 0
        const actual = codeTotals ? (parseAmountNumber(codeTotals.actual) ?? 0) : 0
        const isActive = code === activeCurrency
        // Display-only ratio for the severity rule only; the bar derives its fill width.
        const spendPct = planned > 0 ? (actual / planned) * 100 : 0
        const numberClass = stripNumberClass(isActive, summaryLoading)
        return (
          <button
            key={code}
            ref={(el) => { chipRefs.current[code] = el }}
            type="button"
            role="tab"
            id={`currency-tab-${code}`}
            aria-selected={isActive}
            tabIndex={isActive ? 0 : -1}
            aria-controls="budget-currency-panel"
            onClick={() => selectCurrency(code)}
            className={`inline-flex flex-col items-stretch justify-center gap-1 px-2 py-1 border rounded-sm bg-surface select-none transition-colors cursor-pointer min-h-8 pointer-coarse:min-h-[44px] max-sm:shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ${
              isActive ? 'border-primary ring-1 ring-primary' : 'border-border text-text-muted hover:bg-surface-hover hover:text-text'
            }`}
          >
            <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
              <span className={numberClass}>
                {formatAmount(codeTotals ? codeTotals.planned : '0')}
              </span>
              <span className="font-mono text-[10px] font-medium uppercase tracking-wider text-text-muted">{code}</span>
            </span>
            {codeTotals && planned > 0 && (
              <BudgetBar
                spent={codeTotals.actual}
                planned={codeTotals.planned}
                fillClass={severityFill(spendPct)}
                elapsed={paceElapsed}
              />
            )}
          </button>
        )
      })}
    </div>
  )

  // Exact column totals for the currency shown, summed straight off the
  // rows the table renders. The rows carry every category whose summary
  // item holds money in the period - archived ones included - the same
  // set summary.totals sums, so these figures equal the currency chip's
  // values for every period and currency by construction. BigInt cents,
  // never float.
  const totalPlanned = sumAmounts(rows.map((r) => r.planned))
  const totalActual = sumAmounts(rows.map((r) => r.actual))
  const totalRemaining = sumAmounts(rows.map((r) => r.remaining))
  const totalScheduled = sumAmounts(rows.map((r) => r.scheduled))
  const totalScheduledPending = sumAmounts(rows.map((r) => r.scheduled_pending))
  // What stays once the still-unpaid scheduled money goes out: remaining
  // plan minus the pending part of scheduled, exact cents.
  const freeAfterScheduled = subtractAmounts(totalRemaining, totalScheduledPending)
  const totalScheduledPaid = subtractAmounts(totalScheduled, totalScheduledPending)
  // Planned income dated in the period, for the currency shown; '0'
  // until the summary loads.
  const expectedIncome = summary?.expected_income[activeCurrency] ?? '0'
  // String-sign check: toCents is not exported, and sumAmounts never
  // returns '-0.00', so a leading minus is exactly "the total is negative".
  const totalRemainingNegative = totalRemaining.startsWith('-')
  const totalLabel = t('detail.total')

  // Outside-the-budget figures for the currency shown, from the summary's
  // workspace-wide per-currency record (a currency with no such money is
  // absent from it). The uncategorized line hides when both its figures
  // are zero. The income line shows on the main budget only - the saved
  // default, or the first active budget until one is saved - and hides
  // when zero; "not planned" is income minus the planned column above,
  // exact cents.
  const mainBudgetId = workspace?.default_budget_id ?? budgets.find((b) => b.is_active)?.id ?? null
  const isMainBudget = mainBudgetId === budgetId
  const outsideRecord = summary?.outside_budget[activeCurrency] ?? null
  const outsideUncategorized =
    outsideRecord != null &&
    (outsideRecord.uncategorized_spending !== '0.00' || outsideRecord.uncategorized_count !== 0)
      ? { spending: outsideRecord.uncategorized_spending, count: outsideRecord.uncategorized_count }
      : null
  const outsideIncome =
    outsideRecord != null && isMainBudget && outsideRecord.income !== '0.00' ? outsideRecord.income : null

  // Activity link params, frozen: the viewed period's bounds travel
  // verbatim in Activity's own filter vocabulary (the category param
  // parses as a CSV list on the Activity side, from/to are ISO dates). A
  // degenerate no-period render (transient auto-pick pass) links without
  // bounds rather than linking nowhere.
  const activityPeriodSearch = selectedPeriod
    ? `&from=${selectedPeriod.start_date}&to=${selectedPeriod.end_date}`
    : ''
  // The uncategorized line's destination: the same period bounds plus the
  // uncategorized expense filter, so the list holds exactly the
  // transactions the figures count.
  const uncategorizedUrl = `/transactions?type=expense&uncategorized=1${activityPeriodSearch}`

  // Phone category cards: the table rows enriched with display-only status,
  // spend ratio (attention ordering) and the Activity deep link
  // for the viewed period. Persisted amounts stay exact strings;
  // parseAmountNumber math is display-only and never sent back.
  const phoneCards = rows.map((row) => {
    const plannedNum = parseAmountNumber(row.planned) ?? 0
    const actualNum = parseAmountNumber(row.actual) ?? 0
    const status: CategoryStatus =
      actualNum > plannedNum ? 'over' : plannedNum > 0 && actualNum / plannedNum >= 0.75 ? 'near' : 'onTrack'
    // The card's scheduled-line warning, the same exact claim as the
    // desktop cell's chip: pending money above zero that no longer
    // fits the remaining plan (exact cents; null renders the normal
    // line, since an overspent category with nothing scheduled must
    // not claim "Over by" its whole deficit).
    const scheduledOverDiff = subtractAmounts(row.scheduled_pending, row.remaining)
    // Archived cards never warn: the over-by claim is an attention status,
    // and the muted card carries figures only.
    const scheduledOverBy =
      !row.category.is_archived &&
      isAboveZero(row.scheduled_pending) &&
      !scheduledOverDiff.startsWith('-') &&
      scheduledOverDiff !== '0.00'
        ? scheduledOverDiff
        : null
    return {
      ...row,
      status,
      pct: plannedNum > 0 ? (actualNum / plannedNum) * 100 : 0,
      // Frozen Activity filter params for the viewed period (the category
      // param parses as a CSV list on the Activity side); a null
      // selectedPeriod (transient auto-pick render) degrades to the
      // category-only link rather than emitting from=undefined.
      activityUrl: selectedPeriod
        ? `/transactions?category=${row.category.id}&from=${selectedPeriod.start_date}&to=${selectedPeriod.end_date}`
        : `/transactions?category=${row.category.id}`,
      // The planned list uses the same link vocabulary (category plus the
      // period's from/to); same null-selectedPeriod degradation.
      scheduledUrl: selectedPeriod
        ? `/planned?category=${row.category.id}&from=${selectedPeriod.start_date}&to=${selectedPeriod.end_date}`
        : `/planned?category=${row.category.id}`,
      scheduledOverBy,
    }
  })
  // Needs attention first: over-budget rows, then near-limit, percent
  // descending inside each; On track keeps natural category order - the
  // worst rows surface without scrolling. Archived-with-money cards trail
  // as their own muted group - never an attention member, no bar, no
  // status word: they hold money from before the archive, not a plan.
  const byPctDesc = (a: (typeof phoneCards)[number], b: (typeof phoneCards)[number]) => b.pct - a.pct
  const phoneGroups = [
    {
      key: 'attention' as const,
      rows: [
        ...phoneCards.filter((r) => !r.category.is_archived && r.status === 'over').sort(byPctDesc),
        ...phoneCards.filter((r) => !r.category.is_archived && r.status === 'near').sort(byPctDesc),
      ],
    },
    {
      key: 'onTrack' as const,
      rows: phoneCards.filter((r) => !r.category.is_archived && r.status === 'onTrack'),
    },
    { key: 'archived' as const, rows: phoneCards.filter((r) => r.category.is_archived) },
  ]

  // Resolved in the body, not inside the JSX: the literal-string lint only
  // recognizes the unaliased t() callee, in attributes and children alike.
  const addLabel = tBookmarks('addLabel')
  const editLabel = tBookmarks('editLabel')

  // List is position-ordered (hook contract), so find() IS "first in position
  // order". Pinned is irrelevant here (an unpinned bookmark is still the
  // bookmark this button would edit).
  const matchedBookmark =
    bookmarks.find(
      (b) => b.kind === 'budget' && b.budget_id === budgetId
        && b.currency_code === activeCurrency,
    ) ?? null

  return (
    <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
      {/* Mobile: title first line, period switcher wraps to a full-width row below. */}
      <PageHeader
        backTo="/budgets"
        breadcrumb={t('title')}
        title={budget?.name ?? t('budgetFallback')}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            {/* One wrapping group for both action clusters: the header's
                actions slot does not wrap itself, so this group owns the
                phone-width wrapping. */}
            {allPeriods.length > 0 && (
              <div className="flex items-center gap-1 max-sm:w-full">
                <button
                  type="button"
                  onClick={() => goToPeriod(-1)}
                  disabled={!hasPrev}
                  aria-label={t('detail.previousPeriod')}
                  className={stepButtonClass}
                >
                  <ChevronLeft size={14} strokeWidth={1.5} aria-hidden="true" />
                </button>
                <div className="w-56 max-sm:w-auto max-sm:flex-1">
                  <PeriodPicker
                    periods={allPeriods}
                    value={periodId}
                    onChange={selectPeriod}
                    limit={7}
                    onViewAll={() => navigate(`/budgets/${budgetId}/periods`)}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => goToPeriod(1)}
                  disabled={!hasNext || isPlanningNext || nextPreview != null}
                  aria-label={t('detail.nextPeriod')}
                  title={selectedIdx === ascPeriods.length - 1 && canPlanAhead ? t('detail.planNextPeriod') : undefined}
                  className={stepButtonClass}
                >
                  <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
                </button>
                {canCopyPlan && (
                  <>
                    {/* Copy the viewed period's plan from another one: the
                        always-reachable home of the gesture. The copied-plan
                        provenance line disappears once the plan is edited or
                        re-copied, and the entry point must survive that - so
                        it lives here beside the stepper on every cadence,
                        not on the line. Icon-button idiom of the period
                        tools beside it; disabled with them while the
                        selection is still settling. */}
                    <span className="w-px h-4 bg-border mx-1" aria-hidden="true" />
                    <button
                      type="button"
                      onClick={() => { setCopyPlanSourceId(null); setCopyPlanOpen(true) }}
                      disabled={!selectedPeriod}
                      title={t('detail.copyFromAnotherPeriod')}
                      aria-label={t('detail.copyFromAnotherPeriod')}
                      className={chevronButtonClass}
                    >
                      <Copy size={14} strokeWidth={1.5} aria-hidden="true" />
                    </button>
                  </>
                )}
                {budget?.cadence === 'custom' && canManageAccounts && (
                  <>
                    {/* Divider between the copy-plan tool and period management
                        (patterns.md §5 group divider, vertical form). Each icon
                        cluster is divider-separated, so the padded hit areas
                        stay clear of the neighbours'. */}
                    <span className="w-px h-4 bg-border mx-1" aria-hidden="true" />
                    {/* Adjacent icon buttons (BudgetsPage pattern): real padded hit
                        areas instead of .touch-hit (expanded areas would overlap -
                        responsive.md); §3 restores the hover bg the card buttons
                        omit, and rounded-none for icon-only. */}
                    <button
                      type="button"
                      onClick={() => openPeriodModal('add')}
                      title={t('detail.addPeriod')}
                      aria-label={t('detail.addPeriod')}
                      className="flex items-center justify-center p-1.5 rounded-none pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] pointer-coarse:-my-2 text-text-muted hover:text-text hover:bg-surface-hover transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                    >
                      <Plus size={14} strokeWidth={1.5} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => selectedPeriod && openPeriodModal('edit', selectedPeriod)}
                      disabled={!selectedPeriod}
                      title={selectedPeriod ? t('detail.editPeriodAria', { name: displayPeriodName(selectedPeriod) }) : t('detail.editPeriod')}
                      aria-label={selectedPeriod ? t('detail.editPeriodAria', { name: displayPeriodName(selectedPeriod) }) : t('detail.editPeriod')}
                      className={chevronButtonClass}
                    >
                      <Pencil size={14} strokeWidth={1.5} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => selectedPeriod && setDeletingPeriod(selectedPeriod)}
                      disabled={!selectedPeriod}
                      title={selectedPeriod ? t('detail.deletePeriodAria', { name: displayPeriodName(selectedPeriod) }) : t('detail.deletePeriod')}
                      aria-label={selectedPeriod ? t('detail.deletePeriodAria', { name: displayPeriodName(selectedPeriod) }) : t('detail.deletePeriod')}
                      className="flex items-center justify-center p-1.5 rounded-none pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] pointer-coarse:-my-2 text-text-muted hover:text-negative hover:bg-negative-bg transition-colors disabled:opacity-30 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                    >
                      <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            )}
            {/* Header action group: the labeled actions wrap as ONE unit so
                justify-between can never fling them to opposite ends of the row,
                and a wrapping row carries them together. The group itself wraps
                only when the two buttons cannot share a line at all. */}
            <div className="flex flex-wrap items-center gap-3">
              {canEditPlan && !summaryLoading && !nextPreview && (
                /* Edit plan: page-wide draft mode for the viewed currency.
                   Disabled while open, so the header keeps its layout (the
                   sticky footer owns exiting). Absent while the summary is
                   still loading: entering then would
                   snapshot the not-yet-loaded rows (planned '0') and read
                   every row as changed. */
                <button type="button" onClick={enterEditMode} disabled={editOpen} className={secondaryButtonClass}>
                  <Pencil size={13} className="inline mr-1" /> {t('detail.editPlan')}
                </button>
              )}
              {/* Budget settings: the admin-only write surface (name,
                  periods, main-budget, archive and delete). Hidden from
                  other roles with the rest of the mutation actions. */}
              {canManageAccounts && (
                <button type="button" onClick={() => navigate(`/budgets/${budgetId}/settings`)} className={secondaryButtonClass}>
                  <Settings size={13} className="inline mr-1" /> {t('detail.settings')}
                </button>
              )}
              {/* Bookmark this budget+currency view, labeled like its sibling
                  header action. Any role - personal resource: a bookmark is the
                  user's own convenience view, never a workspace mutation. With a
                  matching non-archived bookmark already saved for this budget and
                  the viewed currency, the button becomes the edit affordance for
                  that row (filled glyph) instead of a second create. */}
              <button
                type="button"
                onClick={() =>
                  setBookmarkModal(matchedBookmark ? { mode: 'edit', bookmark: matchedBookmark } : { mode: 'create' })
                }
                className={secondaryButtonClass}
              >
                {matchedBookmark
                  ? <Bookmark size={13} fill="currentColor" className="inline mr-1" />
                  : <BookmarkPlus size={13} className="inline mr-1" />}{' '}
                {matchedBookmark ? editLabel : addLabel}
              </button>
            </div>
          </div>
        }
        showAccountActions
      />

      {!nextPreview && isPast && (
        <p className="text-xs text-warning-text mb-3">{t('detail.pastPeriodNote')}</p>
      )}
      {!nextPreview && isFuture && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-3">
          <p className="text-xs text-text-muted">{t('detail.futurePeriodNote')}</p>
          {/* A future AUTOMATIC period (custom periods have the header tools)
              can be removed outright - the same confirm as the custom-cadence
              delete, admin-gated like the delete endpoint. */}
          {selectedPeriod && !selectedPeriod.is_custom && canManageAccounts && (
            <button
              type="button"
              onClick={() => setDeletingPeriod(selectedPeriod)}
              className={provenanceActionClass(true)}
            >
              <Trash2 size={12} strokeWidth={1.5} aria-hidden="true" /> {t('detail.removeFuturePeriod')}
            </button>
          )}
        </div>
      )}
      {/* Copied-plan provenance line: shown while the period's plan is still
          a pristine copy - plan_copied_from set and plan_edited_at null.
          Any plan edit breaks the link server-side, and an explicit
          copy-from-another-period stamps plan_edited_at, so either condition
          hides the line (the same rule both budget surfaces apply). The
          line's one gesture resets the plan from scratch; "Copy from another
          period" lives in the header's period tools on every cadence, so
          the gesture survives the line disappearing. The gesture is hidden
          during a plan edit (mutating behind open drafts would race the
          save) and on past periods (immutable history, like edit-plan). */}
      {!nextPreview &&
        selectedPeriod?.plan_copied_from_name != null &&
        selectedPeriod?.plan_edited_at == null && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-3">
          <span className="text-xs text-text-muted">
            {t('detail.planCopiedFrom', { name: selectedPeriod.plan_copied_from_name })}
          </span>
          {canManageAccounts && !editOpen && !isPast && (
            <button type="button" onClick={() => setClearPlanConfirmOpen(true)} className={provenanceActionClass()}>
              {t('detail.startFromZero')}
            </button>
          )}
        </div>
      )}

      {nextPreview ? (
        /* Next-period preview: the derived dates and the not-planned note,
            nothing else - no ledger, no summary, no totals. The Plan button
            below is the only thing that creates the period; write-gated
            because materializing creates data. The block is also the swipe
            target, so the gesture that stepped into the preview steps back
            out of it. */
        <div className="border border-border rounded-sm bg-surface p-6 max-sm:p-4 touch-pan-y" {...periodStepDrag}>
          <h2 className="text-sm font-medium text-text">{displayPeriodName(nextPreview)}</h2>
          <p className="font-mono text-[11px] font-normal text-text-muted mt-0.5">
            {formatPeriodRange(nextPreview.start_date, nextPreview.end_date)}
          </p>
          <p className="text-sm text-text-muted mt-4">{t('detail.previewNotPlanned')}</p>
          {canWrite && selectedPeriod && (
            <button
              type="button"
              onClick={() => void planNext()}
              disabled={isPlanningNext}
              className={`${primaryButtonClass} mt-4`}
            >
              {t('detail.planNextFromSource', {
                name: displayPeriodName(nextPreview),
                source: displayPeriodName(selectedPeriod),
              })}
            </button>
          )}
        </div>
      ) : budget?.cadence === 'custom' && periods.length === 0 ? (
        /* Custom budget with no periods: nothing to summarize or plan - the
           designed empty state (patterns.md §2 "Periods" row) replaces the
           ledger. Non-admins see the message without the CTA. */
        <EmptyState
          icon={<CalendarRange size={48} strokeWidth={1.5} className="text-text-muted/30" />}
          heading={t('periods.emptyHeading')}
          message={t('periods.emptyMessage')}
          action={canManageAccounts ? { label: t('periods.addPeriod'), onClick: () => openPeriodModal('add') } : undefined}
        />
      ) : summaryLoading ? (
        <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="h-10 bg-surface-muted rounded-sm animate-pulse" />)}</div>
      ) : (
        <section
          role="tabpanel"
          id="budget-currency-panel"
          aria-labelledby={activeCurrency ? `currency-tab-${activeCurrency}` : undefined}
          onKeyDown={onPanelKeyDown}
        >
        {currencyStrip}
        {/* Desktop only: row-order control - needs-attention-first is the
            default; the natural category order is one click away and
            remembered per budget. Phones do without it: their card list
            groups by attention on its own. w-56 matches the PeriodPicker
            width idiom. */}
        <div className="flex items-center justify-end mb-2 max-sm:hidden">
          <Select
            value={rowOrder}
            onChange={selectRowOrder}
            options={[
              { value: 'attention', label: t('detail.sortOptionAttention') },
              { value: 'natural', label: t('detail.sortOptionNatural') },
            ]}
            aria-label={t('detail.sortAriaLabel')}
            className="w-56"
          />
        </div>
        {/* Desktop: ledger table. Hidden on mobile in favor of the card list below. */}
        <div className="border border-border rounded-sm bg-surface overflow-x-auto max-sm:hidden">
          <table className="w-full text-sm">
            <thead>
              {showCurrencyBand && !multiCurrency && (
                <tr className="text-[9px] font-mono uppercase tracking-widest text-text-muted border-b border-border">
                  <th className="sticky left-0 z-10 bg-surface" />
                  <th colSpan={4} className="px-4 py-1 font-medium">
                    {currencySwitcher}
                  </th>
                </tr>
              )}
              <tr className="text-[9px] font-mono uppercase tracking-widest text-text-muted border-b border-border">
                {/* Sticky: row identity stays put while amount columns scroll (S3). */}
                <th className="text-left px-4 py-2 sticky left-0 z-10 bg-surface">{t('detail.colCategory')}</th>
                <th className="text-right px-4 py-2">{t('detail.colPlanned')}</th>
                <th className="text-right px-4 py-2">{t('detail.colScheduled')}</th>
                <th className="text-right px-4 py-2">{t('detail.colActual')}</th>
                <th className="text-right px-4 py-2">{t('detail.colRemaining')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {orderedRows.map(({ category, planned, actual, remaining, scheduled, scheduled_pending }) => {
                const cellKey = `${category.id}:${activeCurrency}`
                const draft = planDrafts[cellKey]
                const attention = attentionOf(planned, actual)
                // Archived rows render muted with the badge instead of the
                // attention chips: they hold money from before the archive,
                // not a plan to track - no status chips, no over-by
                // warning. The figures and the menu (with Restore) stay.
                const archivedRow = category.is_archived
                // "Scheduled to pay exceeds remaining" is a status claim, so
                // it compares in exact cents: a float compare can flip a row
                // at exact equality. The claim also needs pending money above
                // zero: an overspent category with nothing scheduled would
                // otherwise claim "Over by" its whole deficit.
                const scheduledOverBy = subtractAmounts(scheduled_pending, remaining)
                const scheduledOver = isAboveZero(scheduled_pending) && !scheduledOverBy.startsWith('-') && scheduledOverBy !== '0.00'
                const scheduledOverLabel = scheduledOver
                  ? t('detail.overByScheduled', { amount: formatAmount(scheduledOverBy) })
                  : undefined
                return (
                  <tr key={category.id}>
                    {/* Sticky cell keeps its own solid bg and the row
                        identity: the Activity link (name + trailing chevron -
                        a bare label does not read as a link), the status
                        chip, and the row's menu trigger. The name truncates
                        inside the cell so long names share the sticky cell
                        with the chip at narrow table widths; the chevron
                        sits inside the Link but outside the truncating span
                        so it can never be ellipsized away. The cell's
                        overflow-hidden clip is why the trigger's menu opens
                        in floating mode (the panel would be cut off). */}
                    <td className={`px-4 py-2 ${archivedRow ? 'text-text-muted' : 'text-text'} whitespace-nowrap sticky left-0 z-10 max-w-[16rem] overflow-hidden bg-surface`}>
                      <span className="flex items-center gap-2">
                        <Link
                          to={`/transactions?category=${category.id}${activityPeriodSearch}`}
                          className="flex items-center gap-0.5 min-w-0 hover:text-primary transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                        >
                          <span className="truncate">{category.name}</span>
                          <ChevronRight size={12} strokeWidth={1.5} aria-hidden="true" className="shrink-0 text-text-muted" />
                        </Link>
                        {archivedRow && <ArchivedBadge />}
                        {!archivedRow && attention.status === 'over' && (
                          <span className={statusOverChipClass}>{t('detail.statusOver')}</span>
                        )}
                        {!archivedRow && attention.status === 'near' && (
                          <span className={statusNearChipClass}>{t('detail.statusNearLimit')}</span>
                        )}
                        {canWrite && rowMenuControls(category, true)}
                      </span>
                    </td>
                    <td className={`px-4 py-2 text-right font-mono ${archivedRow ? 'text-text-muted' : 'text-planned'}`}>
                      {draft !== undefined ? (
                        <span className="inline-flex flex-col items-end font-sans">
                          {/* text (not number): comma-decimal typing must reach JS as text;
                              savePlan normalizes at the commit boundary. */}
                          <input
                            type="text"
                            inputMode="decimal"
                            value={draft}
                            aria-label={t('detail.plannedFor', { name: category.name })}
                            onChange={(e) => onDraftChange(cellKey, e.target.value)}
                            onKeyDown={(e) => {
                              // Enter saves through savePlan's own guards
                              // (invalid-draft toast, changed rows only,
                              // in-flight save); Escape cancels - a dirty
                              // draft asks before being discarded.
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                void savePlan()
                              } else if (e.key === 'Escape') {
                                e.preventDefault()
                                // Consume the key: a dirty draft opens the
                                // discard ConfirmDialog within this same
                                // keypress, and its fresh document-level
                                // Escape listener (useOverlay) would
                                // otherwise see this still-dispatching
                                // keystroke and close the dialog before it
                                // ever paints.
                                e.stopPropagation()
                                cancelEdit()
                              }
                            }}
                            className="w-24 pointer-coarse:min-h-[44px] bg-surface-hover border border-border rounded-none px-2 py-1 font-mono text-xs tabular-nums text-text focus:ring-2 focus:ring-border-focus focus:outline-hidden"
                          />
                          {scheduledOffers[cellKey] && (
                            /* Offer the row's scheduled total: one click fills
                                the draft with the exact wire string; nothing
                                saves until Save plan. whitespace-nowrap keeps
                                the label on one line so the button never
                                grows the Planned column's floor. */
                            <button
                              type="button"
                              onClick={() => onDraftChange(cellKey, scheduledOffers[cellKey])}
                              className={`${secondaryButtonClass} whitespace-nowrap mt-1 font-sans`}
                            >
                              {/* The amount rides a mono span: Geist never renders a currency amount. */}
                              <Trans
                                i18nKey="detail.useScheduled"
                                t={t}
                                values={{ amount: formatAmount(scheduledOffers[cellKey]) }}
                                components={{ amount: <span className="font-mono tabular-nums" /> }}
                              />
                            </button>
                          )}
                          {rowErrors[cellKey] && <span className="text-negative text-xs mt-0.5">{rowErrors[cellKey]}</span>}
                        </span>
                      ) : (
                        formatAmount(planned)
                      )}
                    </td>
                    {/* Scheduled: normal text color - the three ledger
                        colors stay reserved for the planned/actual/remaining
                        columns. When anything is scheduled the whole cell is
                        one Link to the planned list, filtered to this
                        category and the viewed period (paid and pending
                        items alike); nothing scheduled renders plain 0.00
                        like the other columns. The chip only flags pending
                        money that no longer fits the remaining plan, and
                        the cell's title repeats its sentence for pointer
                        and screen-reader users alike. */}
                    <td
                      className={`px-4 py-2 text-right font-mono ${archivedRow ? 'text-text-muted' : 'text-text'}`}
                      title={archivedRow ? undefined : scheduledOverLabel}
                    >
                      {isAboveZero(scheduled) ? (
                        <Link
                          to={`/planned?category=${category.id}${activityPeriodSearch}`}
                          className="inline-flex flex-col items-end gap-0.5 hover:text-primary transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                        >
                          <span>{formatAmount(scheduled)}</span>
                          {isAboveZero(scheduled_pending) && (
                            <span className="text-xs text-text-muted whitespace-nowrap">
                              {t('detail.toPay', { amount: formatAmount(scheduled_pending) })}
                            </span>
                          )}
                          {!archivedRow && scheduledOverLabel && <span className={statusNearChipClass}>{scheduledOverLabel}</span>}
                        </Link>
                      ) : (
                        formatAmount(scheduled)
                      )}
                    </td>
                    <td className={`px-4 py-2 text-right font-mono ${archivedRow ? 'text-text-muted' : 'text-actual'}`}>{formatAmount(actual)}</td>
                    <td className={`px-4 py-2 text-right font-mono ${archivedRow ? 'text-text-muted' : (parseAmountNumber(remaining) ?? 0) < 0 ? 'text-negative-text' : 'text-remaining'}`}>
                      {formatAmount(remaining)}
                    </td>
                  </tr>
                )
              })}
              {rows.length === 0 && (
                <tr><td colSpan={5} className="px-4 py-6 text-center text-text-muted">{t('detail.noCategories')}</td></tr>
              )}
              {canWrite && !editOpen && (
                /* The list's last row: a name and, when the viewed period is
                    editable (past periods are immutable history, like Edit
                    plan), an optional plan for it. Enter in either field
                    adds and keeps the row - the fields clear on success and
                    focus stays for the next one. */
                <tr>
                  <td className="px-4 py-2 sticky left-0 z-10 bg-surface max-w-[16rem]">
                    <input
                      type="text"
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          handleAddCategory()
                        }
                      }}
                      placeholder={t('detail.newCategoryPlaceholder')}
                      maxLength={100}
                      className={inputClass}
                    />
                  </td>
                  <td className="px-4 py-2 text-right">
                    {canEditPlan && (
                      /* Width floor sized to the longest localized
                          placeholder, so it reads whole in every catalog
                          language; the width stays the w-24 column idiom. */
                      <input
                        type="text"
                        inputMode="decimal"
                        value={newCategoryPlan}
                        onChange={(e) => setNewCategoryPlan(e.target.value)}
                        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            handleAddCategory()
                          }
                        }}
                        placeholder={t('detail.addPlanPlaceholder')}
                        className="w-24 min-w-44 bg-surface-hover border border-border rounded-none px-2 py-1 font-mono text-xs tabular-nums text-text text-right placeholder:text-text-muted focus:ring-2 focus:ring-border-focus focus:outline-hidden"
                      />
                    )}
                  </td>
                  <td colSpan={2} />
                  <td className="px-4 py-2 text-right">
                    <button
                      type="button"
                      onClick={handleAddCategory}
                      disabled={addCategory.isPending || newCategoryName.trim() === ''}
                      title={t('detail.addCategory')}
                      aria-label={t('detail.addCategory')}
                      className="inline-flex items-center justify-center p-1.5 rounded-none pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] text-text-muted hover:text-text hover:bg-surface-hover transition-colors disabled:opacity-30 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                    >
                      <Plus size={14} strokeWidth={1.5} aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              )}
            </tbody>
            {rows.length > 0 && (
              <tfoot>
                <tr className="bg-background border-t border-border">
                  {/* Same 9px label dialect as the thead (this page's
                      established register), not the canonical 10px tfoot
                      form - designer-sanctioned deviation. Sticky so the
                      label survives horizontal scroll like the header and
                      row identity cells; bg-background matches the tinted
                      footer row, not the bg-surface used above. */}
                  <td className="text-left px-4 py-2 sticky left-0 z-10 bg-background text-[9px] font-mono uppercase tracking-widest text-text-muted">
                    {totalLabel}
                  </td>
                  <td className="px-4 py-2 text-right font-mono font-medium tabular-nums text-planned">{formatAmount(totalPlanned)}</td>
                  <td className="px-4 py-2 text-right font-mono font-medium tabular-nums text-text">
                    <span className="inline-flex flex-col items-end">
                      <span>{formatAmount(totalScheduled)}</span>
                      {/* The sentence wraps inside a width cap: nowrap, its
                          full length set this column's width floor and the
                          whole table scrolled horizontally at widths where
                          all five columns would otherwise fit. The cap is
                          wide enough that every catalog's sentence wraps to
                          two full lines, never a lone trailing fragment. */}
                      <span className="text-xs font-normal text-text-muted max-w-[12rem]">
                        {t('detail.freeAfterScheduled', { amount: formatAmount(freeAfterScheduled) })}
                      </span>
                    </span>
                  </td>
                  <td className="px-4 py-2 text-right font-mono font-medium tabular-nums text-actual">{formatAmount(totalActual)}</td>
                  <td className={`px-4 py-2 text-right font-mono font-medium tabular-nums ${totalRemainingNegative ? 'text-negative-text' : 'text-remaining'}`}>
                    {formatAmount(totalRemaining)}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {/* Outside-the-budget figures under the desktop ledger box (the
            phone twin mounts under the summary card below). Desktop-only:
            the phone stack renders its own instance. */}
        {(outsideUncategorized !== null || outsideIncome !== null) && (
          <div className="mt-2 max-sm:hidden">
            <BudgetOutsideLines
              uncategorizedSpending={outsideUncategorized?.spending ?? null}
              uncategorizedCount={outsideUncategorized?.count ?? null}
              uncategorizedUrl={uncategorizedUrl}
              income={outsideIncome}
              plannedTotal={totalPlanned}
            />
          </div>
        )}

        {/* Archived categories: a collapsed group under the ledger, fed from
            the same archived-inclusive query as the rows above. Restore and
            Delete live in each row's menu. */}
        {archivedCategories.length > 0 && (
          <div className="mt-2 max-sm:hidden">
            <Disclosure
              title={t('detail.archivedCount', { count: archivedCategories.length })}
              open={archivedOpen}
              onToggle={() => setArchivedOpen((prev) => !prev)}
            >
              <div className="border border-border rounded-sm divide-y divide-border">
                {archivedCategories.map((category) => (
                  <div key={category.id} className={`flex items-center justify-between gap-2 px-3 ${controlHeightClass}`}>
                    <span className="flex items-center gap-2 min-w-0">
                      {recordGlyph(category)}
                      <span className="text-sm truncate text-text-muted">{category.name}</span>
                    </span>
                    <span className="flex items-center gap-2 shrink-0">
                      <ArchivedBadge />
                      {canWrite && rowMenuControls(category)}
                    </span>
                  </div>
                ))}
              </div>
            </Disclosure>
          </div>
        )}

        {/* Mobile: summary card, then grouped category cards. The old
            3-column cards and the totals card are superseded - the summary
            card shows the same exact figures with ledger swatches. Also
            the period-swipe target: the only non-scrollable content region
            on this page (see periodStepDrag above). */}
        <div className="sm:hidden space-y-2 touch-pan-y" {...periodStepDrag}>
          {showCurrencyBand && !multiCurrency && (
            <div className="text-[9px] font-mono uppercase tracking-widest text-text-muted py-0.5">
              {currencySwitcher}
            </div>
          )}
          {rows.length > 0 && (
            <>
              <BudgetSummaryCard
                planned={totalPlanned}
                actual={totalActual}
                remaining={totalRemaining}
                scheduled={totalScheduled}
                scheduledPaid={totalScheduledPaid}
                scheduledPending={totalScheduledPending}
                freeAfterScheduled={freeAfterScheduled}
                expectedIncome={expectedIncome}
              />
              {/* The lines sit directly under the summary card (the space-y
                  stack owns the gap); the desktop twin is above. */}
              <BudgetOutsideLines
                uncategorizedSpending={outsideUncategorized?.spending ?? null}
                uncategorizedCount={outsideUncategorized?.count ?? null}
                uncategorizedUrl={uncategorizedUrl}
                income={outsideIncome}
                plannedTotal={totalPlanned}
              />
            </>
          )}
          <BudgetCategoryList
            groups={phoneGroups}
            activeCurrency={activeCurrency}
            editDrafts={planDrafts}
            onDraftChange={onDraftChange}
            scheduledOffers={scheduledOffers}
            rowErrors={rowErrors}
            paceElapsed={paceElapsed}
            onSavePlan={savePlan}
            onCancelEdit={cancelEdit}
            menuActions={rowActions}
            onOpenMenu={setRowActionCategory}
            archived={archivedCategories}
            addRow={canWrite && !editOpen
              ? {
                  name: newCategoryName,
                  plan: newCategoryPlan,
                  showPlan: canEditPlan,
                  pending: addCategory.isPending,
                  onNameChange: setNewCategoryName,
                  onPlanChange: setNewCategoryPlan,
                  onSubmit: handleAddCategory,
                }
              : undefined}
          />
          {rows.length === 0 && (
            <div className="border border-border rounded-sm bg-surface px-4 py-6 text-center text-sm text-text-muted">
              {t('detail.noCategories')}
            </div>
          )}
        </div>
        </section>
      )}

      {editOpen && (
        /* Edit-plan footer: sticky over the scrolling page (the shared
            footer paint from bottomNavClearance.ts - page-colored band,
            top hairline, and the filler strip that masks the gap below
            the band; the phone bottom-nav clearance comes from the same
            module). Its keyboard-inset inline style is deliberately NOT
            copied: it belongs to FormPage's inner-scroll layout; this
            footer sits in the normally-scrolling page. Labels wrap, no
            fixed widths - Slavic strings run longer than English. */
        <div className={`sticky bottom-0 ${STICKY_FOOTER_PHONE_BOTTOM_CLASS} ${STICKY_FOOTER_BAND_CLASS} mt-4`}>
          <div className="flex items-center justify-between gap-3 max-sm:gap-2 flex-wrap">
            <span className="text-xs text-text-muted tabular-nums">{t('detail.changedCount', { count: changedCount })}</span>
            <div className="flex items-center gap-2 max-sm:grid max-sm:w-full max-sm:grid-cols-2">
              {/* Bulk fill: every empty plan of the viewed currency adopts
                  its scheduled total as a draft; the toast reports how many
                  rows it filled. */}
              <button type="button" onClick={fillEmptyFromScheduled} disabled={isSavingPlan} className={`${secondaryButtonClass} max-sm:col-span-2`}>
                {t('detail.fillFromScheduled')}
              </button>
              <button type="button" onClick={cancelEdit} disabled={isSavingPlan} className={secondaryButtonClass}>
                {t('detail.cancel')}
              </button>
              <button type="button" onClick={savePlan} disabled={isSavingPlan || changedCount === 0} className={primaryButtonClass}>
                {t('detail.savePlan')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rename prompt (the row menu's Rename): one field with the stored
          name selected, plus the shared appearance picker. Nested overlays
          render after the page content so DOM order stacks them above it. */}
      {renaming && (
        <Modal
          open
          onClose={closeRename}
          size="sm"
          className="p-6"
          title={t('detail.renameTitle')}
          footer={
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={closeRename} className={secondaryButtonClass}>
                {t('detail.cancel')}
              </button>
              <button
                type="submit"
                form={renameFormId}
                disabled={renameCategory.isPending || trimmedRename === '' || renameUnchanged}
                className={primaryButtonClass}
              >
                {renameCategory.isPending ? t('detail.renameSaving') : t('detail.rowRename')}
              </button>
            </div>
          }
        >
          <form id={renameFormId} onSubmit={handleSubmitRename}>
            <div>
              <label htmlFor="category-rename-name" className={labelClass}>
                {t('detail.renameLabel')} <span className="text-negative">*</span>
              </label>
              <input
                id="category-rename-name"
                type="text"
                value={renameDraft}
                onChange={(e) => {
                  setRenameDraft(e.target.value)
                  if (renameError) setRenameError(null)
                }}
                maxLength={100}
                ref={attachNameInput}
                aria-invalid={renameError != null || undefined}
                aria-describedby={renameError != null ? 'category-rename-error' : undefined}
                className={`${inputClass} ${renameError ? 'bg-negative-bg border-negative ring-1 ring-negative' : ''}`}
              />
              {renameError && (
                <div id="category-rename-error" role="alert" className="mt-1 flex items-center gap-1 text-[11px] text-negative font-medium">
                  <AlertCircle size={12} className="shrink-0" />
                  <span>{renameError}</span>
                </div>
              )}
            </div>
            <IconColorPicker
              icon={renameIcon}
              color={renameColor}
              name={renameDraft}
              onChange={(next) => { setRenameIcon(next.icon); setRenameColor(next.color) }}
            />
          </form>
        </Modal>
      )}

      {/* Merge sheet (the row menu's Merge into): the row's category is the
          SOURCE that goes away; the sheet picks the target that keeps the
          history, previews what moves, and confirms the merge. Targets are
          the budget's other ACTIVE categories - archived ones stay out of
          the choice. Nested overlays render after the page content so DOM
          order stacks them above it. */}
      {merging && (
        <CategoryMergeSheet
          budgetId={budgetId}
          source={merging}
          targets={activeCategories.filter((c) => c.id !== merging.id)}
          onMerged={handleMergeCompleted}
          onClose={() => setMerging(null)}
        />
      )}

      {/* Delete sheet (any row menu's Delete): shows what the delete does
          to the category's rows and plans before the destructive button
          enables; "Move them to..." swaps this sheet for the merge sheet
          with the same category as the source. Nested overlays render
          after the page content so DOM order stacks them above it. */}
      {deletingCategory && (
        <CategoryDeleteSheet
          budgetId={budgetId}
          category={deletingCategory}
          hasMoveTargets={activeCategories.some((c) => c.id !== deletingCategory.id)}
          onMoveThemTo={() => { setDeletingCategory(null); setMerging(deletingCategory) }}
          onDeleted={handleDeleteCompleted}
          onClose={() => setDeletingCategory(null)}
        />
      )}

      {/* Touch overflow sheet for a category row's menu - the fine-pointer
          menu lives in each row's OverflowMenu trigger. */}
      <ActionSheet
        open={!!rowActionCategory}
        onClose={() => setRowActionCategory(null)}
        title={rowActionCategory?.name}
        actions={rowActionCategory ? rowActions(rowActionCategory) : []}
      />

      {periodModal && (
        <PeriodFormModal
          key={`${periodModal.mode}-${periodModal.period?.id ?? 'new'}-${periodModal.nonce}`}
          mode={periodModal.mode}
          budgetId={budgetId}
          period={periodModal.period}
          onClose={() => setPeriodModal(null)}
        />
      )}

      {bookmarkModal && (
        <BookmarkFormModal
          budgetContext={bookmarkModal.mode === 'create'
            ? {
                budgetId,
                budgetName: budget?.name ?? '',
                currencyCode: activeCurrency,
              }
            : null}
          bookmark={bookmarkModal.mode === 'edit' ? bookmarkModal.bookmark : null}
          onClose={() => setBookmarkModal(null)}
        />
      )}

      <ConfirmDialog
        isOpen={!!deletingPeriod}
        title={t('detail.deletePeriodDialog.title')}
        message={t('detail.deletePeriodDialog.message', { name: deletingPeriod ? displayPeriodName(deletingPeriod) : '' })}
        onConfirm={() => deletingPeriod && deletePeriod.mutate(deletingPeriod.id)}
        onCancel={() => setDeletingPeriod(null)}
        isPending={deletePeriod.isPending}
      />

      {/* Discard-changes confirm behind Cancel-with-changes and dirty
          period/currency switches (the unsavedChanges precedent in
          Transactions). Confirm runs the deferred proceed action. */}
      <ConfirmDialog
        isOpen={!!discardConfirm}
        title={t('detail.confirmCancelEdit.title')}
        message={discardConfirm?.message ?? ''}
        confirmLabel={t('detail.confirmCancelEdit.confirm')}
        destructive
        onConfirm={() => {
          setDiscardConfirm(null)
          discardConfirm?.proceed()
        }}
        onCancel={() => setDiscardConfirm(null)}
      />

      {/* Start-from-zero confirm: one press zeroes the viewed period's plan
          (the rows stay for refilling). Destructive confirm with nothing to
          correct - closes on both outcomes. */}
      <ConfirmDialog
        isOpen={clearPlanConfirmOpen}
        title={t('detail.clearPlanTitle')}
        message={t('detail.clearPlanMessage', { name: selectedPeriod ? displayPeriodName(selectedPeriod) : '' })}
        confirmLabel={t('detail.startFromZero')}
        onConfirm={() => clearPlan.mutate()}
        onCancel={() => setClearPlanConfirmOpen(false)}
        isPending={clearPlan.isPending}
      />

      {/* Apply-forward prompt after a clean plan save: default No (Cancel is
          autofocused), Yes copies the saved categories' new amounts into
          every later period. */}
      <ConfirmDialog
        isOpen={!!applyForwardAsk}
        title={t('detail.applyForwardTitle')}
        message={t('detail.applyForwardMessage', { periods: laterPeriodsLabel })}
        confirmLabel={t('detail.applyForwardConfirm')}
        onConfirm={() => applyForwardAsk && applyForward.mutate(applyForwardAsk.categoryIds)}
        onCancel={() => setApplyForwardAsk(null)}
        isPending={applyForward.isPending}
      />

      {/* Copy-from-another-period: pick a source period of this budget, one
          press applies (the same shape as the merge dialog). */}
      <Modal
        open={copyPlanOpen}
        onClose={() => setCopyPlanOpen(false)}
        size="sm"
        className="p-6"
        title={t('detail.copyPlanTitle')}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setCopyPlanOpen(false)} className={secondaryButtonClass}>
              {t('detail.cancel')}
            </button>
            <button
              type="button"
              onClick={() => { if (copyPlanSourceId != null) copyPlan.mutate(copyPlanSourceId) }}
              disabled={copyPlanSourceId == null || copyPlan.isPending}
              className={primaryButtonClass}
            >
              {copyPlan.isPending ? t('detail.copying') : t('detail.copyPlanConfirm')}
            </button>
          </div>
        }
      >
        <p className="text-xs text-text-muted -mt-3 mb-4">
          {t('detail.copyPlanBody', { name: selectedPeriod ? displayPeriodName(selectedPeriod) : '' })}
        </p>
        <div className="mb-4">
          <label className={labelClass}>{t('detail.copyPlanSourceLabel')}</label>
          <Select
            value={copyPlanSourceId}
            onChange={setCopyPlanSourceId}
            options={allPeriods
              .filter((p) => p.id !== periodId)
              .map((p) => ({ value: p.id, label: displayPeriodName(p) }))}
            placeholder={t('detail.selectPeriodPlaceholder')}
            aria-label={t('detail.copyPlanSourceLabel')}
            className="w-full"
          />
        </div>
      </Modal>
    </div>
  )
}
