import { useEffect, useRef, useState } from 'react'
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { Copy, Download, Plus, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { transactionsApi, type TransactionOrdering } from '../api/client'
import { wsKey, wsPlaceholder } from '../api/queryKeys'
import { useWorkspace } from '../contexts/WorkspaceContext'
import type { Bookmark, Transaction, UserWorkspaceSettings } from '../types'
import { useAccounts, useBudgets, useEnabledCurrencies, useMultiCurrency, useTransaction, useWorkspaceCategories } from '../hooks/useDomain'
import { useBookmarks } from '../hooks/useBookmarks'
import { useTags } from '../hooks/useTags'
import { bookmarkColorVar } from '../components/bookmarks/bookmarkMeta'
import { usePermissions } from '../hooks/usePermissions'
import { useUserPreferences } from '../contexts/UserPreferencesContext'
import { useUpdateWorkspaceSettings, useWorkspaceSettings } from '../hooks/useWorkspaceSettings'
import { useActivityScope } from '../hooks/useActivityScope'
import { signedAmountClass } from '../utils/amountStyle'
import { formatAmount } from '../utils/format'
import { isCalendarMonth, shiftMonth } from '../utils/dates'
import { runBlobExport } from '../utils/blobExport'
import { currencyLabel } from '../utils/currencies'
import { getApiErrorMessage } from '../utils/errors'
import { getStoredPageSize, setStoredPageSize } from '../utils/pageSize'
import { amountParam, createUpdateParams, intListParam, intParam, useStalePageReset } from '../utils/params'
import { activeFilterCount, budgetChangePatch, buildTransactionsFilters, clearAllFilters, type FilterDef, type TransactionsFilterLookups, type TransactionsFilterValues } from '../utils/listFilters'
import { buildDefaultsLatch, capturePageDefaults } from '../utils/pageDefaults'
import { findMatchingBookmark, paramsFromSearchParams } from '../utils/bookmarks'
import { useOpenedFromBookmark } from '../hooks/useOpenedFromBookmark'
import { useBreakpoint, useIsTouch } from '../hooks/useBreakpoint'
import { useTransactionDeferredDelete } from '../hooks/useDeferredDelete'
import { useMainScrollRestoration } from '../hooks/useMainScrollRestoration'
import { useTransactionForm } from '../hooks/useTransactionForm'
import { tappableProps } from '../utils/tappable'
import BookmarkFormModal from '../components/modals/bookmarks/BookmarkFormModal'
import ConfirmDialog from '../components/common/ConfirmDialog'
import Pagination from '../components/common/Pagination'
import SearchInput from '../components/common/SearchInput'
import Select from '../components/common/Select'
import SwipeRow from '../components/common/SwipeRow'
import ListTotalsStrip from '../components/common/ListTotalsStrip'
import { recordGlyph } from '../components/common/IconColorPicker'
import { type AppliedFilterChip } from '../components/common/AppliedFilters'
import MonthStepper, { stepperRangeLabel } from '../components/common/MonthStepper'
import { FiltersTrigger } from '../components/filters/FiltersTrigger'
import FilterSheet from '../components/filters/FilterSheet'
import FilterChipsBar from '../components/filters/FilterChipsBar'
import DateRangeEditor from '../components/filters/DateRangeEditor'
import MultiChoiceEditor from '../components/filters/MultiChoiceEditor'
import AmountRangeEditor from '../components/filters/AmountRangeEditor'
import ActivityTabs from '../components/layout/ActivityTabs'
import SavedViewChips from '../components/bookmarks/SavedViewChips'
import PageHeader from '../components/layout/PageHeader'
import DetailPanel from '../components/layout/DetailPanel'
import SplitView from '../components/layout/SplitView'
import FavoriteFormModal, { type FavoriteDefaults } from '../components/transactions/FavoriteFormModal'
import TransactionAddRow from '../components/transactions/TransactionAddRow'
import TransactionFormFields from '../components/transactions/TransactionFormFields'
import TransactionRecord from '../components/transactions/TransactionRecord'
import TransactionsTable from '../components/transactions/TransactionsTable'
import { primaryButtonClass, secondaryButtonClass } from '../components/common/formStyles'

const TYPE_OPTIONS = [
  { value: 'income', labelKey: 'type.income' },
  { value: 'expense', labelKey: 'type.expense' },
  { value: 'adjustment', labelKey: 'type.adjustment' },
] as const

// Curated sort options; the backend's ORDERING_PATTERN allows more, but the
// Select only offers what reads well in a divider-row list.
const SORT_OPTIONS = [
  { value: '-date', labelKey: 'sort.newest' },
  { value: 'date', labelKey: 'sort.oldest' },
  { value: '-amount', labelKey: 'sort.amountDesc' },
  { value: 'amount', labelKey: 'sort.amountAsc' },
  { value: 'description', labelKey: 'sort.description' },
] as const

// The backend's default when no ?ordering= is sent: picking it clears the
// param so the URL stays clean for the common case.
const DEFAULT_SORT: TransactionOrdering = '-date'

// Last committed search term, remembered across visits. The URL ?search= param
// always wins over the stored value.
const SEARCH_STORAGE_KEY = 'owlgarth_tx_search'

function readStoredSearch(): string {
  try {
    return localStorage.getItem(SEARCH_STORAGE_KEY) ?? ''
  } catch {
    // Storage unavailable (private mode): remembering is best-effort.
    return ''
  }
}

/** Filter facets exactly as the list query's key uses them (what the server
 *  receives), for the panel keep/close reconcile below. */
interface RecordFilterFacets {
  search: string
  accountFilter: number[]
  typeFilter: string[]
  currencyFilter: string[]
  budgetFilter: number[]
  categoryFilter: number[]
  uncategorized: boolean
  tagFilter: number[]
  amountMin: string
  amountMax: string
  dateFrom: string
  dateTo: string
}

/** Exact cents of a backend amount string (BigInt, never parseFloat -
    backend amounts are exact 2-decimal strings; shorter fractions pad). */
function amountCents(raw: string): bigint {
  const negative = raw.startsWith('-')
  const abs = negative ? raw.slice(1) : raw
  const [intPart, fracPart = ''] = abs.split('.')
  return (negative ? -1n : 1n) * BigInt((intPart || '0') + fracPart.padEnd(2, '0').slice(0, 2))
}

/** Exact cents of an amount-filter bound string, rounded toward +infinity
    (a lower bound) or -infinity (an upper bound) past the 2nd decimal.
    The server compares the RAW decimal bound, so a 3+-decimal bound must
    never round in the keep-open direction: tx >= ceil(bound) proves
    tx >= bound, and tx <= floor(bound) proves tx <= bound. Unparseable
    strings read as unset, mirroring the server skipping the facet when
    the URL value is garbage. */
function amountBoundCents(raw: string, ceil: boolean): bigint | null {
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(raw)) return null
  const negative = raw.startsWith('-')
  const abs = raw.replace(/^[+-]/, '')
  const [intPart, fracPart = ''] = abs.split('.')
  let result = BigInt((intPart || '0') + fracPart.slice(0, 2).padEnd(2, '0'))
  // Digits past the 2nd decimal: "up" means +1 cent on a positive bound
  // but only dropping the tail on a negative one (toward zero is toward
  // +infinity); floor is the mirror image.
  const hasTail = fracPart.slice(2).replace(/0+$/, '').length > 0
  if (hasTail && ceil !== negative) result += 1n
  return negative ? -result : result
}

/** Chip body click for facets with no editor surface: AppliedFilters
 *  replaces the editor-opener with this prop, so the editor machinery
 *  never opens an empty panel for them. Module-level so every render
 *  passes the same handler. */
const noopBodyClick = () => {}

/**
 * Conservative client-side mirror of the list query's server filters:
 * returns true only when the record PROVABLY still matches every facet
 * the server applies. Budget and category filters OR-match transaction
 * ITEMS server-side, and item categories are not in the list payload, so
 * a record matching only through the item arm reads false here (close) -
 * sound for keep-open, the only decision this drives: a panel showing a
 * record the list no longer contains is the worse failure mode.
 *
 * The uncategorized flag evaluates its provable arm only: the payload
 * shows the transaction's own category but no item categories, so a
 * categorized row is provably excluded while an own-category-null row
 * stays open (an item carrying a category would exclude it server-side).
 * That gap is acceptable: the flag's only in-page change is removal
 * (widening), so every panel open while the chip shows was already
 * server-matched at open time.
 */
function recordStillMatches(tx: Transaction, f: RecordFilterFacets): boolean {
  if (f.accountFilter.length && !f.accountFilter.includes(tx.account_id ?? -1)) return false
  if (f.typeFilter.length && !f.typeFilter.includes(tx.type)) return false
  if (f.currencyFilter.length && !f.currencyFilter.includes(tx.currency_code)) return false
  if (f.dateFrom && tx.date < f.dateFrom) return false
  if (f.dateTo && tx.date > f.dateTo) return false
  if (f.search && !tx.description.toLowerCase().includes(f.search.toLowerCase())) return false
  if (f.uncategorized && tx.category_id != null) return false
  const minCents = amountBoundCents(f.amountMin, true)
  if (minCents !== null && amountCents(tx.amount) < minCents) return false
  const maxCents = amountBoundCents(f.amountMax, false)
  if (maxCents !== null && amountCents(tx.amount) > maxCents) return false
  if (f.categoryFilter.length && (tx.category_id == null || !f.categoryFilter.includes(tx.category_id))) return false
  if (f.budgetFilter.length && (tx.category_budget_id == null || !f.budgetFilter.includes(tx.category_budget_id))) return false
  // Tags ARE in the list payload, so this facet evaluates exactly (OR over
  // the row's tags, the server's tag_id rule).
  if (f.tagFilter.length && !f.tagFilter.some((id) => tx.tags.some((tag) => tag.id === id))) return false
  return true
}

// Arrival gate + page shell. The per-page defaults must resolve before the
// content mounts: a cold-cache materialization of built-ins would flip every
// control a moment later. Both gate queries are boot-time fetches with a
// staleTime, so warm by the time users reach the page - the gate binds on
// cold cache and workspace switch only. An errored settings query opens the
// gate with settings undefined and the content degrades to the page
// built-ins (pageDefaults normalizes undefined to all-null) rather than
// blocking the page.
export default function Transactions() {
  const { t } = useTranslation('transactions')
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { isDesktop, isTablet } = useBreakpoint()
  // 640-1023 scroll memory: <main> is the scroll container on that band
  // and a route swap clamps it (hooks/useMainScrollRestoration.ts).
  useMainScrollRestoration(isTablet)
  const { canWrite } = usePermissions()
  const { data: settings, isLoading: settingsLoading } = useWorkspaceSettings()
  const { isLoading: preferencesLoading, calendarStartDay } = useUserPreferences()
  const defaultsLoading = settingsLoading || preferencesLoading

  const [isExporting, setIsExporting] = useState(false)
  // Skeleton delay: a skeleton flashing for a fast cache hit is its own
  // banned pattern, so the pulse shows only after the load has visibly
  // stalled. The setter lives ONLY inside the timer callback (a synchronous
  // set in the effect body would trip set-state-in-effect); the reset when
  // the gate reopens is the fall-through adjust below.
  const [skeletonShown, setSkeletonShown] = useState(false)
  useEffect(() => {
    if (!defaultsLoading) return
    const timer = setTimeout(() => setSkeletonShown(true), 300)
    return () => clearTimeout(timer)
  }, [defaultsLoading])

  // The ?new= param drives the in-flow create panel at 1024+ (the content
  // reads it below); the wrapper needs it for the below-1024 redirect.
  // Garbage reads as unset (the page's garbage-filter idiom): ?new=foo
  // renders the plain list on every tier.
  const newParam = searchParams.get('new')

  // Below 1024 the create entry is the /new page (the FAB on phones, this
  // button on tablets); at 1024+ it opens the create panel. The branch
  // lives INSIDE the handler - the button stays mounted on every tier. The
  // account filter carries only when it resolves to exactly one id: /new
  // seeds a single account, never a CSV list.
  const handleCreate = () => {
    if (isDesktop) {
      // The ?new= param is the create panel's open state (shareable,
      // reload-safe). Drop any selected record - create wins the panel
      // slot - and any stale copy seed. REPLACE: an in-page selection
      // write is not a history step, so Back still leaves the page in
      // one press.
      const next = new URLSearchParams(searchParams)
      next.set('new', 'transaction')
      next.delete('copy')
      navigate(`/transactions?${next.toString()}`, { replace: true })
      return
    }
    const accountIds = intListParam(searchParams, 'account')
    navigate(accountIds.length === 1 ? `/new?account=${accountIds[0]}` : '/new')
  }

  const { activityTitle, breadcrumb } = useActivityScope()

  // Fall-through reset of the skeleton flag (lands on false, which disproves
  // its own guard - terminates by construction; StrictMode-idempotent).
  if (!defaultsLoading && skeletonShown) setSkeletonShown(false)

  // Export reads the URL at click time instead of threading the content's
  // effective derivations across the boundary: the URL is the source of
  // truth once the defaults have materialized into it. Tradeoff: a click
  // inside the brief cold-cache gate window exports all-time / no type -
  // a benign degradation; every click after materialization matches the
  // on-screen view. Single-type semantics preserved verbatim: only a single
  // selected type narrows the file - a multi-type selection (a materialized
  // income+expense default, or a hand-set ?type=income,expense) sends NO
  // type, exactly what today's handler does with a 2+ entry list.
  const handleExportView = async () => {
    setIsExporting(true)
    // runBlobExport never throws; it owns every export toast.
    const rawType = searchParams.get('type')
    const exportType = rawType === null ? [] : rawType.split(',').filter((v) => TYPE_OPTIONS.some((o) => o.value === v))
    const from = searchParams.get('from') ?? ''
    const to = searchParams.get('to') ?? ''
    await runBlobExport(
      () => transactionsApi.exportView({
        date_from: from || undefined,
        date_to: to || undefined,
        transaction_type: exportType.length === 1 ? exportType[0] : undefined,
      }),
      {
        filename: `transactions_${from || 'all'}_${to || 'all'}.json`,
        loadingMessage: t('preparingExport'),
        successMessage: t('exportComplete'),
        errorMessage: t('exportFailed'),
      },
    )
    setIsExporting(false)
  }

  // Below 1024 the create surface is /new: a ?new= URL loaded or resized
  // into that band redirects there, forwarding ?copy= so a shared copy
  // link keeps its source. REPLACE: the ?new= URL is an implementation
  // detail of the desktop panel, not a history step. intParam drops
  // garbage copy values, so ?new=transaction&copy=abc degrades to /new.
  if (!isDesktop && newParam === 'transaction') {
    const copyId = intParam(searchParams, 'copy')
    return <Navigate to={copyId !== null ? `/new?copy=${copyId}` : '/new'} replace />
  }

  return (
    <div className="p-6 max-sm:p-0 max-w-5xl mx-auto [&>header]:max-sm:mb-2">
      {/* The title row and the Activity tab row stay mounted through the gate:
          route changes move focus to the page h1, and chrome that pops in
          after the gate is churn. The gated region is everything below the
          tab row. */}
      <PageHeader
        title={activityTitle}
        breadcrumb={breadcrumb}
        actions={
          <>
            {/* Visible on mobile too: export is a read action with no FAB twin. */}
            <button
              type="button"
              onClick={handleExportView}
              disabled={isExporting}
              title={t('exportTitle')}
              className={secondaryButtonClass}
            >
              <Download size={13} className="inline mr-1" /> {t('exportView')}
            </button>
            {/* Hidden on phones (the FAB owns creation there); on tablets
                below 1024 it navigates to /new, at 1024+ it opens the
                create panel. */}
            {canWrite && (
              <button
                type="button"
                onClick={handleCreate}
                className={`${primaryButtonClass} max-sm:hidden`}
              >
                <Plus size={13} className="inline mr-1" /> {t('newTransaction')}
              </button>
            )}
          </>
        }
        showAccountActions
      />
      {/* Tab row: navigation chrome like the title row, mounted above the
          arrival gate. Later header actions append at this row's end - the
          control sizes to its segments and leaves the row's end free.
          Below sm the row wraps when the one-line content does not fit:
          the tab control keeps the first line and the trailing buttons
          take a second line at the row's end. */}
      <div className="flex max-sm:flex-wrap items-center gap-2 mb-3">
        <ActivityTabs />
      </div>
      {/* Saved-view chips: phone navigation chrome like the tab row, so it
          stays above the arrival gate (it reads the bookmarks query, not
          the defaults). */}
      <SavedViewChips kind="transactions" />

      {defaultsLoading ? (
        // Under the 300ms threshold the gated region simply holds - a blank
        // beat is imperceptible, a skeleton flash is the anti-pattern. The
        // skeleton shapes approximate the control row the defaults feed
        // (search / filters toggle / bookmark / save / sort) plus the page's
        // own list-row idiom.
        skeletonShown ? (
          <div className="space-y-3" aria-hidden="true">
            <div className="h-9 bg-surface-muted rounded-sm animate-pulse" />
            <div className="space-y-2 pt-1">
              {[0, 1, 2, 3].map((i) => <div key={i} className="h-10 bg-surface-muted rounded-sm animate-pulse" />)}
            </div>
          </div>
        ) : null
      ) : (
        <TransactionsContent settings={settings} calendarStartDay={calendarStartDay} />
      )}
    </div>
  )
}

interface TransactionsContentProps {
  /** Member-settings blob resolved by the arrival gate; undefined only when
      the settings query errored (built-ins apply). */
  settings: UserWorkspaceSettings | undefined
  /** Calendar start day (1 = Monday .. 7 = Sunday) for the week default. */
  calendarStartDay: number
}

function TransactionsContent({ settings, calendarStartDay }: TransactionsContentProps) {
  const { t } = useTranslation('transactions')
  const { t: tCommon } = useTranslation('common')
  const { canWrite } = usePermissions()
  const { workspace } = useWorkspace()
  const multiCurrency = useMultiCurrency()
  const { data: accounts = [] } = useAccounts(false)
  const { data: currencies = [] } = useEnabledCurrencies()
  // Facet lists for the filter registry (availability + summaries). Shared
  // cache entries: the same keys the editors' option lists read, so one
  // fetch per stale window with the toolbar closed.
  const { data: budgets = [] } = useBudgets(false)
  const { data: categories = [] } = useWorkspaceCategories(false)
  const { data: tags = [] } = useTags()

  // Filter state lives in the URL: shareable, bookmarkable, back-button friendly.
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  // The list page hosts the record panel at 1024+, so it reads :id itself
  // (both /transactions and /transactions/:id render this component there).
  const { isMobile, isDesktop } = useBreakpoint()
  const params = useParams()
  const recordId = params.id && /^\d+$/.test(params.id) ? Number(params.id) : null
  // The create panel opens on the exact ?new=transaction value at 1024+
  // (garbage reads as unset, the page's garbage-filter idiom). Viewers
  // never create, so their ?new= is inert: the panel never opens for
  // them and the first row open strips the param from the URL. The
  // below-1024 wrapper redirect lands on /new, which redirects
  // non-writers on its own. Precedence: the create panel wins the panel
  // slot over a selected record - every create-open write drops the
  // selection path, so the two states are never both visible.
  const createOpen = canWrite && isDesktop && searchParams.get('new') === 'transaction'
  // Shares the ['transactions','detail',id] cache entry with the record page
  // and the /new copy query - one entry per id, refreshed by every
  // family-wide invalidation.
  const {
    data: record,
    isLoading: recordLoading,
    isError: recordError,
    isFetching: recordFetching,
  } = useTransaction(recordId)
  // Remembered search: when the URL carries no ?search= param (fresh visit),
  // the last committed term fills the box. Seeded once at mount (the lazy
  // useState initializer reads storage exactly once); after that the URL
  // param is the single source of truth.
  const [restoredSearch, setRestoredSearch] = useState(() =>
    searchParams.get('search') === null ? readStoredSearch() : '',
  )
  const search = searchParams.get('search') ?? restoredSearch
  // Toolbar search input (640+): the applied Search chip's body focuses
  // it. The phone instance needs no ref - the chips row is hidden below
  // sm, so the chip cannot be clicked there.
  const searchInputRef = useRef<HTMLInputElement>(null)
  const accountFilter = intListParam(searchParams, 'account')
  const budgetFilter = intListParam(searchParams, 'budget')
  const categoryFilter = intListParam(searchParams, 'category')
  const tagFilter = intListParam(searchParams, 'tag')
  // Filters by the transaction's stored own currency (account-less rows match
  // their own), never the informational original-amount facet.
  const enabledCodes = new Set(currencies.map((c) => c.code))
  // URL param is a CSV of codes; unknown/stale entries drop (type-filter idiom).
  const currencyFilter = (searchParams.get('currency') ?? '')
    .split(',')
    .filter((c) => enabledCodes.has(c))
  const amountMin = searchParams.get('amount_min') ?? ''
  const amountMax = searchParams.get('amount_max') ?? ''
  const rawFrom = searchParams.get('from')
  const rawTo = searchParams.get('to')
  const rawType = searchParams.get('type')
  // The budget page's outside-the-budget link carries this flag (its
  // uncategorized figures link to exactly this list); bookmarks replay
  // it. This page never writes it - the chip's X and Clear all remove
  // it - so any other value reads as unset.
  const rawUncategorized = searchParams.get('uncategorized')
  const uncategorizedFilter = rawUncategorized === '1' || rawUncategorized === 'true'
  const page = intParam(searchParams, 'page') ?? 1
  // Garbage ?ordering= values read as unset (status-filter idiom): the Select
  // shows the default placeholder and the request sends nothing.
  const rawOrdering = searchParams.get('ordering')

  // Session defaults, restoredSearch pattern generalized to three facets:
  // the lazy initializer computes the latch ONCE from the resolved settings
  // and the mount-time URL (the latch builder is pure) - a mount WITH any
  // param of a facet never defaults that facet (a partial date deep link
  // kills only the range latch; the missing bound is never auto-filled).
  // A facet is null in the latch when its params are present, when the
  // stored value equals the page built-in, or when the range resolves to
  // 'all' - null means "write nothing", so a fresh all-null blob latches
  // only the built-in current month, the same default as Planned and
  // Transfers.
  // Consumed - never re-applies - once a facet's param has been present
  // (see the adjusts below); a fresh mount re-initializes (accepted).
  const [defaultsLatch, setDefaultsLatch] = useState(() =>
    buildDefaultsLatch(settings, 'transactions', searchParams, calendarStartDay),
  )

  // Consume adjusts - fall-through render-adjusts on local state (the
  // sanctioned shape; never an effect, never router state). The
  // materialization write below lands every live facet at once, so several
  // consumes can fire on the same pass: FUNCTIONAL updaters are load-bearing
  // (an object-spread of the closure's stale latch would let the last write
  // resurrect facets an earlier one had killed). Each updater lands on a
  // value that disproves its own guard - the adjust terminates by
  // construction; hooks below stay unconditional; on the pass where it
  // fires the params already win the derivations, so no query key churns.
  if (defaultsLatch.range && (rawFrom !== null || rawTo !== null)) setDefaultsLatch((l) => ({ ...l, range: null }))
  if (defaultsLatch.type && rawType !== null) setDefaultsLatch((l) => ({ ...l, type: null }))
  if (defaultsLatch.ordering && rawOrdering !== null) setDefaultsLatch((l) => ({ ...l, ordering: null }))

  // Effective values - all reads below (queries, totals, badge, empty
  // state) use the EFFECTIVE value: explicit params win; absent falls back
  // to the still-live latch (the same value the materialization effect
  // below is about to write into the URL). Every filter surface reads
  // these same effective derivations, so no visible mismatch exists
  // before materialization, and after it raw == effective.
  const dateFrom = rawFrom ?? defaultsLatch.range?.from ?? ''
  const dateTo = rawTo ?? defaultsLatch.range?.to ?? ''
  // The type facet is list-valued: param PRESENCE branches (the URL wins
  // outright; a garbage CSV degrades to [] in the page's own read, exactly
  // as today), absent falls back to the latched default list.
  const typeFilter =
    rawType !== null
      ? rawType.split(',').filter((v) => TYPE_OPTIONS.some((o) => o.value === v))
      : (defaultsLatch.type ?? [])
  const ordering = SORT_OPTIONS.some((o) => o.value === rawOrdering)
    ? (rawOrdering as TransactionOrdering)
    : defaultsLatch.ordering

  const [pageSize, setPageSize] = useState(getStoredPageSize)

  const updateParams = createUpdateParams(setSearchParams)

  // One-shot defaults materialization (useStalePageReset shape: the URL
  // write goes through the closure-wrapped updateParams, never
  // setSearchParams directly - the shipped precedent for a no-event URL
  // write from an effect; a render-adjust must not write router state).
  // Fires only while a latch facet is live: entering with a facet's params
  // absent writes the resolved default into the URL (replace, no history
  // entry). The write touches ONLY the defaultable param families
  // (from/to/type/ordering - the type list joins to CSV inside
  // createUpdateParams) plus its automatic ?page drop - never another
  // facet's params. The consume adjusts above then kill the consumed
  // facets, so All time / Clear filters / deep links never re-default
  // within a session; a fresh mount re-initializes the latch (accepted).
  useEffect(() => {
    if (!defaultsLatch.range && !defaultsLatch.type && !defaultsLatch.ordering) return
    updateParams({
      ...(defaultsLatch.range ? { from: defaultsLatch.range.from, to: defaultsLatch.range.to } : {}),
      ...(defaultsLatch.type ? { type: defaultsLatch.type } : {}),
      ...(defaultsLatch.ordering ? { ordering: defaultsLatch.ordering } : {}),
    })
  }, [defaultsLatch, updateParams])

  // Any manual search interaction drops the restored hint and remembers the
  // new term; clearing the box stores '' so the old term can never re-apply.
  const handleSearchChange = (next: string) => {
    setRestoredSearch('')
    try {
      localStorage.setItem(SEARCH_STORAGE_KEY, next)
    } catch {
      // Storage unavailable: remembering is best-effort.
    }
    updateParams({ search: next || null })
  }

  // Shared clear path for the search facet (Clear all and the Search
  // chip's X): the URL param alone is NOT enough - `search = param ??
  // restoredSearch` re-applies the remembered term on the very next
  // render when only the param dies (the re-apply hazard), so the
  // restored hint and the stored value die in the same handler.
  const forgetStoredSearch = () => {
    setRestoredSearch('')
    try {
      localStorage.setItem(SEARCH_STORAGE_KEY, '')
    } catch {
      // Storage unavailable: remembering is best-effort.
    }
  }

  // Each facet counts once, however many values it holds. Default-derived
  // params still count: a materialized default range or type list IS an
  // active filter (badge 1 with the panel closed is honest - the user can
  // see and clear what is filtering the list), so materialized params are
  // never excluded.
  const filterLookups = {
    accounts,
    budgets,
    categories,
    multiCurrency,
    selectedCount: (count: number) => tCommon('multiSelect.selectedCount', { count }),
    typeLabels: Object.fromEntries(TYPE_OPTIONS.map((o) => [o.value, t(o.labelKey)])),
    tags,
    uncategorizedLabel: t('listFilters.uncategorized'),
  }
  const filterDefs = buildTransactionsFilters(filterLookups)
  const filterValues = {
    search,
    account: accountFilter,
    type: typeFilter,
    currency: currencyFilter,
    budget: budgetFilter,
    category: categoryFilter,
    uncategorized: uncategorizedFilter,
    tag: tagFilter,
    amountMin,
    amountMax,
    dateFrom,
    dateTo,
  }
  const activeCount = activeFilterCount(filterDefs, filterValues, filterLookups)

  // The phone filter sheet opens only through its trigger - never
  // automatically. Deep links and bookmarks apply their filters silently;
  // the trigger's badge count is the visible signal that filters are
  // active.
  const [sheetOpen, setSheetOpen] = useState(false)
  // Tier crossing: the sheet is phone-only and the 640+ toolbar row is
  // CSS-gated, so a crossing closes the departing surface - an open sheet
  // surviving an up-crossing would resurrect on rotate-back. Every filter
  // change is already on the URL, so no other state needs preserving.
  // Loop-safe by construction (each write lands on a value that disproves
  // its own guard); StrictMode-idempotent.
  const [prevMobile, setPrevMobile] = useState(isMobile)
  if (prevMobile !== isMobile) {
    setPrevMobile(isMobile)
    if (!isMobile) setSheetOpen(false)
  }

  // Clears URL params only - saved defaults (if any) are untouched: the
  // next fresh entry re-materializes them. Clearing is the user's explicit
  // all-time choice for THIS session (the latch is consumed).
  const clearFilters = () => {
    // clearAllFilters already includes the search def's { search: null }
    // URL write; the remembered value dies here in the same handler.
    forgetStoredSearch()
    updateParams(clearAllFilters(filterDefs))
  }

  // Stepper derivations on the EFFECTIVE range (explicit params win, latch
  // fallback before materialization - the same values the list query uses).
  const exactMonth = isCalendarMonth(dateFrom, dateTo)
  const stepperLabel = stepperRangeLabel(dateFrom, dateTo, t('listFilters.presetAllTime'))
  // Adjacent-month hop: the target computes from exactMonth (the range on
  // screen), never from "today"; shiftMonth's monthRange core rolls
  // out-of-range months by construction. createUpdateParams drops ?page on
  // any patch that does not set it, so no explicit page clearing.
  const handleMonthShift = (delta: number) => {
    if (!exactMonth) return
    updateParams(shiftMonth(exactMonth, delta))
  }

  // Applied-filter chips: every active registry filter except date (the
  // stepper owns the date). Badge and chips read the same isActive, so a
  // materialized default facet shows as a chip exactly when it counts.
  // Amount summaries are numeric in every shape and render font-mono;
  // name/"N selected" summaries stay in the UI font.
  // Registry labelKeys are data strings - plain keys in this namespace,
  // cross-namespace ones 'ns:'-qualified. Typed i18next only accepts a
  // dynamic key alongside an explicit fallback, so the fallback mirrors the
  // key: every landed labelKey resolves and a missing one would render its
  // own key (immediately visible, never a silent blank).
  const filterLabel = (key: string) => t(key, { defaultValue: key })
  const appliedChips: AppliedFilterChip[] = filterDefs
    .filter((d) => d.id !== 'date' && d.isActive(filterValues, filterLookups))
    .map((d) => ({
      id: d.id,
      label: filterLabel(d.labelKey),
      summary:
        d.id === 'search' ? (
          // Free UNBOUNDED text, unlike the bounded name/count/date
          // fragments: cap + ellipsize so one long term cannot stretch
          // the wrapping chips row. inline-block because max-width never
          // applies to a bare inline span; align-bottom because an
          // overflow-hidden inline-block loses the text baseline (its
          // baseline becomes its bottom margin edge), which would sit
          // the fragment slightly above the label.
          <span className="inline-block max-w-[16rem] truncate align-bottom">
            {d.summarize(filterValues, filterLookups)}
          </span>
        ) : d.editor === 'amount' ? (
          <span className="font-mono">{d.summarize(filterValues, filterLookups)}</span>
        ) : (
          d.summarize(filterValues, filterLookups)
        ),
      onRemove: () => {
        // The search facet clears three ways at once (URL param + stored
        // value + restored hint) - see forgetStoredSearch.
        if (d.id === 'search') forgetStoredSearch()
        updateParams(d.clear())
      },
      // A chip body with no editor surface routes here instead of the
      // editor-opener, which would render an empty popover panel. Search
      // focuses its always-visible input; the URL-only uncategorized flag
      // has no surface at all - its body click is inert, the X removes it.
      onBodyClick:
        d.id === 'search'
          ? () => searchInputRef.current?.focus()
          : d.id === 'uncategorized'
            ? noopBodyClick
            : undefined,
    }))

  const isTouch = useIsTouch()

  // Deferred delete: the row hides at once and Undo holds the request back
  // for 5s. pendingId filters the row from BOTH list arms and holds the
  // totals strip in its updating state.
  const { request: requestDelete, pendingId } = useTransactionDeferredDelete()

  // Bookmark capture/edit/update of the current filter view (mount-per-use
  // modal). The session mode latches at click time from the derived match
  // below: a mid-open list refetch can flip the live match, and a
  // render-site ternary would swap a mounted form between create and edit
  // mid-session. Latching freezes the session; the close-then-reopen
  // remount re-seeds the form either way.
  const [bookmarkModal, setBookmarkModal] =
    useState<
      { mode: 'create' } | { mode: 'edit'; bookmark: Bookmark } | { mode: 'update'; bookmark: Bookmark } | null
    >(null)
  const { data: bookmarks = [] } = useBookmarks()
  // The bookmark whose saved view the current URL IS (exact match, page
  // param ignored). Drives the save menu's edit row and the modal's
  // session mode; recomputed on every params change, so it follows the
  // filters live.
  const matchedBookmark = findMatchingBookmark(bookmarks, 'transactions', paramsFromSearchParams(searchParams), calendarStartDay)
  // The bookmark this view was opened from (a bookmark link carries its id
  // in router state). Once the filters drift from its saved view, the menu
  // offers updating it in place - seeding the form from the live params.
  const openedFromBookmark = useOpenedFromBookmark(bookmarks)

  const { data, isLoading } = useQuery({
    queryKey: wsKey(workspace?.id, ['transactions', page, pageSize, ordering, search, accountFilter.join(','), typeFilter.join(','), currencyFilter.join(','), budgetFilter.join(','), categoryFilter.join(','), uncategorizedFilter, tagFilter.join(','), amountMin, amountMax, dateFrom, dateTo]),
    queryFn: () =>
      transactionsApi.getAll({
        page,
        page_size: pageSize,
        search: search || undefined,
        account_id: accountFilter.length ? accountFilter : undefined,
        transaction_type: typeFilter.length ? typeFilter : undefined,
        currency_code: currencyFilter.length ? currencyFilter : undefined,
        budget_id: budgetFilter.length ? budgetFilter : undefined,
        category_id: categoryFilter.length ? categoryFilter : undefined,
        tag_id: tagFilter.length ? tagFilter : undefined,
        amount_gte: amountParam(amountMin),
        amount_lte: amountParam(amountMax),
        uncategorized: uncategorizedFilter || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        ordering: ordering || undefined,
      }),
    // Previous page stays rendered while the next one loads - no skeleton
    // flash on page/filter changes (v5 placeholderData pattern). The
    // workspace check keeps a switch from showing the previous workspace's
    // rows while the new workspace's page loads.
    placeholderData: wsPlaceholder(workspace?.id),
  })

  // A stale ?page= beyond the (possibly shrunken) range resets to page 1 once
  // the response lands; the backend serves the clamped page meanwhile.
  useStalePageReset(page, data, updateParams)

  // Keyed INSIDE the ['transactions'] family so every existing invalidation of
  // that prefix (form modal, delete, extraction) refetches the strip too.
  // Same dependency values as the list query minus page/pageSize/ordering -
  // totals do not depend on pagination or sort.
  const { data: totalsData, isLoading: totalsIsLoading } = useQuery({
    queryKey: wsKey(workspace?.id, ['transactions', 'totals', search, accountFilter.join(','), typeFilter.join(','), currencyFilter.join(','), budgetFilter.join(','), categoryFilter.join(','), uncategorizedFilter, tagFilter.join(','), amountMin, amountMax, dateFrom, dateTo]),
    queryFn: () =>
      transactionsApi.getTotals({
        search: search || undefined,
        account_id: accountFilter.length ? accountFilter : undefined,
        transaction_type: typeFilter.length ? typeFilter : undefined,
        currency_code: currencyFilter.length ? currencyFilter : undefined,
        budget_id: budgetFilter.length ? budgetFilter : undefined,
        category_id: categoryFilter.length ? categoryFilter : undefined,
        tag_id: tagFilter.length ? tagFilter : undefined,
        amount_gte: amountParam(amountMin),
        amount_lte: amountParam(amountMax),
        uncategorized: uncategorizedFilter || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        group_by: 'type',
      }),
  })

  // Save the current view facets as this page's defaults. The URL is the
  // source of truth: the capture helper reads it into the full
  // transactions sub-object - a present page key is a full replace, so
  // every facet is always sent. Toasts are per-call callbacks: the shared
  // hook owns only the cache invalidation.
  const updateSettings = useUpdateWorkspaceSettings()
  const handleSaveDefaults = () => {
    updateSettings.mutate(
      { transactions: capturePageDefaults(searchParams, 'transactions', calendarStartDay) },
      {
        onSuccess: () => toast.success(t('saveDefaultsSuccess')),
        onError: (error) => toast.error(getApiErrorMessage(error, t('saveDefaultsFailed'))),
      },
    )
  }

  // Row tap opens the record page: a PUSH (browser Back replays this
  // list's URL) with the click-time search string in router state, so
  // the record page's header back target preserves the filters and page.
  // Same click-time-URL discipline as handleExportView in the gate
  // wrapper above.
  const openRecord = (tx: Transaction) => {
    navigate(`/transactions/${tx.id}`, { state: { search: searchParams.toString() } })
  }
  // Table row open (640+): the tier fork lives INSIDE the handler so the
  // table stays mounted on every tier. At 1024+ a panel is "already open"
  // when this render sits on /transactions/:id - read at click time so the
  // FIRST open pushes (Back returns to the bare list) and every later
  // selection change replaces (Back never walks a click trail). The list
  // filters travel in the record URL so the list keeps filtering beside
  // the panel; below 1024 the push carries them in router state instead.
  const handleOpenRecord = (tx: Transaction) => {
    if (isDesktop) {
      // Strip the create panel's params: a row click while the panel is
      // open must open the record, not carry ?new= into the record URL
      // where the panel would keep winning the slot.
      const next = new URLSearchParams(searchParams)
      next.delete('new')
      next.delete('copy')
      navigate(
        { pathname: `/transactions/${tx.id}`, search: next.toString() },
        { replace: recordId != null },
      )
    } else {
      navigate(`/transactions/${tx.id}`, { state: { search: searchParams.toString() } })
    }
  }
  // Panel close (X, Escape, or the filter reconcile below): replace keeps
  // the closed record's URL out of Back's path.
  const handleClosePanel = () =>
    navigate({ pathname: '/transactions', search: searchParams.toString() }, { replace: true })
  // Create panel close - the record close write plus dropping the create
  // params: a stale ?copy= must not re-seed the next create. The selection
  // path drops with them (a create-open already superseded any record).
  const closeCreatePanel = () => {
    const next = new URLSearchParams(searchParams)
    next.delete('new')
    next.delete('copy')
    navigate(`/transactions?${next.toString()}`, { replace: true })
  }
  // Copy = create form prefilled from the source, date reset to today. At
  // 1024+ the fork opens the create panel in copy mode (?new= with ?copy=
  // riding along); below 1024 it navigates to /new?copy=. The fork lives
  // INSIDE the handler - the affordance stays mounted on every tier it
  // appears at.
  const openCopy = (tx: Transaction) => {
    if (isDesktop) {
      const next = new URLSearchParams(searchParams)
      next.set('new', 'transaction')
      next.set('copy', String(tx.id))
      navigate(`/transactions?${next.toString()}`, { replace: true })
      return
    }
    navigate(`/new?copy=${tx.id}`)
  }

  // Filter facets only - ordering/page/pageSize do not change membership.
  const filterKey = [search, accountFilter.join(','), typeFilter.join(','), currencyFilter.join(','), budgetFilter.join(','), categoryFilter.join(','), uncategorizedFilter, tagFilter.join(','), amountMin, amountMax, dateFrom, dateTo].join('|')
  // Keep-or-close reconcile for the open panel: when a filter change (or a
  // record error - deleted, foreign) proves the record no longer matches
  // the query, close the panel; a still-matching record stays open even
  // when it falls off the visible page. Response arrival is not an event,
  // so a guarded effect is the only possible seam, and it navigates (a
  // router write, never component state).
  useEffect(() => {
    if (!(isDesktop && recordId != null)) return
    // A create URL wins the panel slot over the record: the reconcile
    // must not navigate away from the open create panel.
    if (createOpen) return
    if (recordLoading) return
    if (recordError || !record || !recordStillMatches(record, { search, accountFilter, typeFilter, currencyFilter, budgetFilter, categoryFilter, uncategorized: uncategorizedFilter, tagFilter, amountMin, amountMax, dateFrom, dateTo })) {
      navigate({ pathname: '/transactions', search: searchParams.toString() }, { replace: true })
    }
    // The effect reads the CURRENT filter values by design; filterKey is
    // the change signal, so the deps list is deliberately partial.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, recordId, isDesktop, createOpen, record, recordLoading, recordError])

  const showAccountColumn = accounts.length > 1
  const items = data?.items ?? []
  // The pending-delete row is hidden from both list arms; the empty-state
  // gate stays on the unfiltered list (data still contains the row until
  // the commit's refetch lands, so deleting the only row on the page does
  // not flash the empty state for the window).
  const visibleItems = pendingId != null ? items.filter((tx) => tx.id !== pendingId) : items

  const accountOptions = accounts.map((a) => ({ value: a.id, label: a.name, leading: recordGlyph(a) }))
  const typeOptions = TYPE_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))
  const sortOptions = SORT_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))
  const currencyOptions = currencies.map((c) => ({ value: c.code, label: currencyLabel(c.code, c.name) }))
  // Editor option lists for the filter editors (sheet level and toolbar
  // popovers): the budget filter narrows the category options and prunes
  // selections that no longer belong (the registry's budget change rule).
  const budgetOptions = budgets.map((b) => ({ value: b.id, label: b.name, leading: recordGlyph(b) }))
  const budgetNames = new Map(budgets.map((b) => [b.id, b.name]))
  const budgetSet = new Set(budgetFilter)
  const showBudgetSuffix = budgets.length > 1 && budgetFilter.length !== 1
  const categoryOptions = categories
    .filter((c) => budgetSet.size === 0 || budgetSet.has(c.budget_id))
    .map((c) => ({
      value: c.id,
      label: showBudgetSuffix ? `${c.name} · ${budgetNames.get(c.budget_id) ?? ''}` : c.name,
      leading: recordGlyph(c),
    }))
  // A tag's color rides the leading slot as a swatch dot (a dot, never a
  // fill); an uncolored tag renders no dot, like a record with no icon.
  const tagOptions = tags.map((tag) => ({
    value: tag.id,
    label: tag.name,
    leading:
      tag.color !== null ? (
        <span
          className="h-2 w-2 rounded-full shrink-0"
          style={{ backgroundColor: bookmarkColorVar(tag.color) }}
        />
      ) : undefined,
  }))

  // Editor bodies for every filter-editor host (the phone sheet's editor
  // level and the toolbar's popovers): each def wired with the options and
  // URL writes above. One wiring, two hosts - the surfaces never diverge.
  const renderFilterEditor = (def: FilterDef<TransactionsFilterValues, TransactionsFilterLookups>) => {
    switch (def.id) {
      case 'date':
        return (
          <DateRangeEditor
            value={{ from: dateFrom, to: dateTo }}
            onChange={(n) => updateParams({ from: n.from, to: n.to })}
          />
        )
      case 'search':
        // Unreachable: hosts never route the search def to an editor
        // surface (the always-visible input IS its editor). Guard so a
        // future host that forgets the skip renders nothing instead of
        // silently falling through.
        return null
      case 'uncategorized':
        // Unreachable twice over: the URL-only facet never enters an
        // editor surface (available: false keeps every offering host
        // away) and the 'none' kind has no body. Same guard rationale
        // as the search case above.
        return null
      case 'account':
        return (
          <MultiChoiceEditor
            value={accountFilter}
            onChange={(v) => updateParams({ account: v })}
            options={accountOptions}
            aria-label={t('filters.byAccountAria')}
          />
        )
      case 'type':
        return (
          <MultiChoiceEditor
            value={typeFilter}
            onChange={(v) => updateParams({ type: v })}
            options={typeOptions}
            aria-label={t('filters.byTypeAria')}
          />
        )
      case 'currency':
        return (
          <MultiChoiceEditor
            value={currencyFilter}
            onChange={(v) => updateParams({ currency: v })}
            options={currencyOptions}
            aria-label={t('filters.byCurrencyAria')}
          />
        )
      case 'budget':
        return (
          <MultiChoiceEditor
            value={budgetFilter}
            onChange={(v) => updateParams(budgetChangePatch(v, filterValues, filterLookups))}
            options={budgetOptions}
            aria-label={t('listFilters.byBudgetAria')}
          />
        )
      case 'category':
        return (
          <MultiChoiceEditor
            value={categoryFilter}
            onChange={(v) => updateParams({ category: v })}
            options={categoryOptions}
            searchable
            aria-label={t('listFilters.byCategoryAria')}
          />
        )
      case 'tag':
        return (
          <MultiChoiceEditor
            value={tagFilter}
            onChange={(v) => updateParams({ tag: v })}
            options={tagOptions}
            searchable
            aria-label={t('listFilters.byTagAria')}
          />
        )
      case 'amount':
        return (
          <AmountRangeEditor
            value={{ min: amountMin, max: amountMax }}
            onChange={(n) => updateParams({ amount_min: n.min, amount_max: n.max })}
          />
        )
    }
  }

  // Resolved in the body, not inside the JSX: the literal-string lint only
  // recognizes the unaliased t() callee, in attributes and children alike.
  // The Save view menu's spec is shared verbatim by the 640+ toolbar slot
  // and the phone sheet's saveView prop below.
  const saveViewSpec = {
    defaults: {
      label: t('saveDefaults'),
      hint: t('saveDefaultsHint'),
      pending: updateSettings.isPending,
      pendingLabel: t('saveDefaultsPending'),
      onSelect: handleSaveDefaults,
    },
    matched: matchedBookmark,
    openedFrom: openedFromBookmark,
    actions: {
      onCreate: () => setBookmarkModal({ mode: 'create' }),
      onEdit: (bookmark: Bookmark) => setBookmarkModal({ mode: 'edit', bookmark }),
      onUpdate: (bookmark: Bookmark) => setBookmarkModal({ mode: 'update', bookmark }),
    },
  }

  // Pagination rides whichever list arm renders (below the phone rows, or
  // inside the split view's list slot - at 1024+ the strip must sit under
  // the table, not span the panel too).
  const pagination = data && data.total > 0 ? (
    <div className="mt-4">
      <Pagination
        page={data.page}
        total_pages={data.total_pages}
        total={data.total}
        page_size={data.page_size}
        onPageChange={(p) => updateParams({ page: p })}
        onPageSizeChange={(s) => { setPageSize(s); setStoredPageSize(s); updateParams({ page: null }) }}
      />
    </div>
  ) : null

  return (
    <>
      {/* Phone rows (below 640): the month stepper and the search + Filters
          row. Their 640+ twins live inside the toolbar row below - a
          CSS-gated dual embed, sanctioned because all shared state lives
          in the URL or props (the stepper's live region announces from the
          visible copy only). */}
      <div className="sm:hidden">
        <MonthStepper
          label={stepperLabel}
          onShift={exactMonth ? handleMonthShift : undefined}
          onOpenEditor={() => setSheetOpen(true)}
        />
      </div>
      {/* Below sm the row holds the search box (full wrap line) and the
          phone Filters trigger; the bookmark/save/sort actions live in the
          phone filter sheet's save rows. The wrap recipe is unchanged: the
          search box claims the full first line (max-sm:basis-full), the
          trigger flows onto the next. min-w-0 lets the search box shrink
          where the row still holds one line. */}
      <div className="flex max-sm:flex-wrap gap-2 mb-3 sm:hidden">
        <SearchInput
          value={search}
          onChange={handleSearchChange}
          placeholder={t('searchPlaceholder')}
          aria-label={t('searchAria')}
          className="flex-1 min-w-0 max-w-sm max-sm:max-w-none max-sm:basis-full"
        />
        <FiltersTrigger open={sheetOpen} count={activeCount} onOpen={() => setSheetOpen(true)} />
      </div>

      {/* 640+ toolbar: stepper (its label opens the date editor popover),
          applied chips (a chip opens its filter's editor), Add filter,
          search, sort, and the Save view menu - one wrapping row, one
          popover at a time. Hidden below 640, where the sheet above is the
          filter surface. */}
      <FilterChipsBar
        filters={filterDefs}
        values={filterValues}
        lookups={filterLookups}
        filterLabel={filterLabel}
        chips={appliedChips}
        onClearAll={clearFilters}
        renderEditor={renderFilterEditor}
        renderStepper={({ openDateEditor, dateEditorOpen }) => (
          <MonthStepper
            inline
            label={stepperLabel}
            onShift={exactMonth ? handleMonthShift : undefined}
            onOpenEditor={openDateEditor}
            editorOpen={dateEditorOpen}
          />
        )}
        search={
          <SearchInput
            value={search}
            onChange={handleSearchChange}
            placeholder={t('searchPlaceholder')}
            aria-label={t('searchAria')}
            className="flex-1 min-w-48 max-w-sm"
            inputRef={searchInputRef}
          />
        }
        sort={
          <Select
            value={ordering}
            onChange={(v) => updateParams({ ordering: v === DEFAULT_SORT ? null : v })}
            options={sortOptions}
            placeholder={t('sort.newest')}
            aria-label={t('sortAria')}
            className="w-48 shrink-0"
          />
        }
        saveView={saveViewSpec}
      />

      {/* Hidden while the list itself is unknown/empty: no rows, no totals. */}
      {(data?.total ?? 0) > 0 && (
        <ListTotalsStrip
          caption={t('totals.caption', { count: data?.total ?? 0 })}
          items={totalsData?.totals ?? []}
          groupLabel={(group) => typeOptions.find((o) => o.value === group)?.label ?? group}
          tone={(group) => (group === 'income' ? 'positive' : group === 'expense' ? 'negative' : 'neutral')}
          help={t('totals.help')}
          isLoading={totalsIsLoading || pendingId != null}
          lineCountHint={currencies.length}
        />
      )}

      {isLoading ? (
        <div className="space-y-2">{[0, 1, 2, 3].map((i) => <div key={i} className="h-10 bg-surface-muted rounded-sm animate-pulse" />)}</div>
      ) : items.length === 0 ? (
        <p className="text-sm text-text-muted">
          {search || activeCount > 0 ? t('emptyFiltered') : t('empty')}
        </p>
      ) : isMobile ? (
        <>
          {/* Phone list: two-line div rows; the touch row tap pushes the
              full record page (openRecord carries the click-time search in
              router state). Opening a record is read-only navigation, so
              every role taps through; the copy/delete affordances on the
              row stay writer-gated. */}
          <div className="border border-border rounded-sm bg-surface divide-y divide-border">
            {visibleItems.map((tx) => {
              // Auto-created facet adjustments are managed by their source
              // transaction: no copy/delete affordances, no tap-to-open.
              const auto = tx.source_transaction_id != null
              return (
                <SwipeRow
                  key={tx.id}
                  enabled={isTouch && canWrite && !auto}
                  actions={[
                    { key: 'duplicate', label: t('rowActions.duplicate'), icon: Copy, onSelect: () => openCopy(tx) },
                    { key: 'delete', label: t('rowActions.delete'), icon: Trash2, destructive: true, onSelect: () => requestDelete(tx) },
                  ]}
                >
                  <div
                    {...(!auto && isTouch ? tappableProps(() => openRecord(tx)) : {})}
                    className={`flex items-center justify-between px-4 py-2.5 text-sm group density-compact:h-8 ${
                      !auto && isTouch ? 'active:bg-surface-hover transition-colors cursor-pointer' : ''
                    }`}
                  >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-text truncate">{tx.description}</span>
                      {tx.type === 'adjustment' && (
                        <span className="text-[9px] font-mono uppercase tracking-wider text-warning-text border border-warning/40 rounded-sm px-1">{t('adjBadge')}</span>
                      )}
                      {auto && (
                        <span title={t('autoBadgeTitle')} className="text-[9px] font-mono uppercase tracking-wider text-text-muted border border-border rounded-sm px-1">{t('autoBadge')}</span>
                      )}
                    </div>
                    {/* Single truncating string - a flex row here would wrap on long
                        category/account names and grow the row past spec height.
                        Tag names ride after the other segments; an empty list
                        adds nothing. */}
                    <div className="text-[10px] font-mono text-text-muted truncate density-compact:hidden">
                      {[tx.date, tx.category_name, showAccountColumn || !tx.account_name ? tx.account_name ?? t('noAccount') : null, ...tx.tags.map((tag) => tag.name)]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0 pl-3">
                    <div className="text-right">
                      <span className={`font-mono whitespace-nowrap ${signedAmountClass(tx.type)}`}>
                        {tx.type === 'expense' ? '−' : tx.type === 'income' ? '+' : ''}
                        {formatAmount(tx.amount)} {multiCurrency ? tx.currency_code : ''}
                      </span>
                      {tx.original_amount && tx.original_currency_code && (
                        <div className="text-[10px] font-mono text-text-muted density-compact:hidden">
                          {formatAmount(tx.original_amount)} {tx.original_currency_code}
                        </div>
                      )}
                    </div>
                    {/* Hover reveals are pointer-fine only - on touch they'd be
                        invisible tap targets; the row tap opens the record page
                        instead. Auto rows keep the block as an `invisible` spacer (no
                        hover, no focus, no clicks) so their amount stays aligned
                        with the editable rows' amounts. */}
                    {canWrite && !isTouch && (
                      <div className={`flex items-center gap-1 ${auto ? 'invisible' : 'opacity-0 group-hover:opacity-100 transition-opacity'}`}>
                        <button onClick={() => openCopy(tx)} title={t('rowActions.copy')} className="text-text-muted hover:text-text p-1"><Copy size={13} /></button>
                        <button onClick={() => requestDelete(tx)} title={t('rowActions.delete')} className="text-text-muted hover:text-negative p-1"><Trash2 size={13} /></button>
                      </div>
                    )}
                  </div>
                  </div>
                </SwipeRow>
              )
            })}
          </div>
          {pagination}
        </>
      ) : (
        <SplitView
          bleed
          list={
            <>
              {/* Inline create row: desktop tier, writers only (the
                  640-1023 band keeps the create page route; viewers
                  never create). Seeded from the account filter only when
                  it resolves to exactly one account. The hotkey stays
                  disabled while a record panel is open and while the
                  create panel is open (?new=) - both are in-flow panels,
                  not overlays, so the row's own overlay check cannot keep
                  the hotkey from stealing their focus. */}
              <TransactionsTable
                items={visibleItems}
                selectedId={isDesktop ? recordId : null}
                showAccountColumn={showAccountColumn}
                multiCurrency={multiCurrency}
                onOpen={handleOpenRecord}
                leadRow={canWrite && isDesktop ? (
                  <TransactionAddRow
                    initialAccountId={accountFilter.length === 1 ? accountFilter[0] : null}
                    hotkeyEnabled={recordId == null && !searchParams.has('new')}
                  />
                ) : null}
              />
              {pagination}
            </>
          }
          panel={createOpen ? (
            <CreateTransactionPanel onClose={closeCreatePanel} />
          ) : isDesktop && recordId != null ? (
            // The record renders its own footer internally (Duplicate and
            // Delete), so the panel shell passes no footer. The title falls
            // back to the generic record label only for the loading window;
            // once loaded the description is the title.
            <DetailPanel title={record?.description ?? t('record.title')} onClose={handleClosePanel}>
              {recordLoading ? (
                // Hold, never flash: fields would flash unstyled while the
                // row loads. A record that errors out (deleted, foreign)
                // closes via the keep/close reconcile above.
                <div className="space-y-3 pt-2" aria-hidden="true">
                  <div className="h-8 bg-surface-muted rounded-sm animate-pulse" />
                  <div className="h-20 bg-surface-muted rounded-sm animate-pulse" />
                </div>
              ) : record ? (
                <TransactionRecord
                  transaction={record}
                  canWrite={canWrite}
                  detailFetching={recordFetching}
                  onDuplicate={openCopy}
                  onDelete={(tx) => {
                    // The panel closes at once (the row is already hidden);
                    // the module-level window survives the route swap and
                    // the toast keeps the Undo affordance.
                    requestDelete(tx)
                    handleClosePanel()
                  }}
                />
              ) : null}
            </DetailPanel>
          ) : null}
        />
      )}

      {/* Mounted before the bookmark modal so the chained modal (opened by
          the sheet's bookmark row, which closes the sheet first) stacks
          above the sheet during its exit animation. */}
      {isMobile && (
        <FilterSheet
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          filters={filterDefs}
          values={filterValues}
          lookups={filterLookups}
          filterLabel={filterLabel}
          updateParams={updateParams}
          renderEditor={renderFilterEditor}
          sort={{
            value: ordering || DEFAULT_SORT,
            options: sortOptions,
            onChange: (v) => updateParams({ ordering: v === DEFAULT_SORT ? null : v }),
          }}
          saveView={saveViewSpec}
          total={data?.total ?? 0}
          footerNoun={t('sheetNoun', { count: data?.total ?? 0 })}
        />
      )}
      {bookmarkModal && (
        <BookmarkFormModal
          // Update mode rides the same pageContext: bookmark + context
          // together means the form seeds and saves from the live view.
          pageContext={bookmarkModal.mode !== 'edit'
            ? { kind: 'transactions', params: paramsFromSearchParams(searchParams) }
            : null}
          bookmark={bookmarkModal.mode === 'create' ? null : bookmarkModal.bookmark}
          onClose={() => setBookmarkModal(null)}
        />
      )}
    </>
  )
}

/** In-flow create/copy host for the SplitView panel slot (the ?new= URL is
 *  the open state; the page passes the close write). Single form flavor:
 *  the fields component renders its full layout (no shared rows), no
 *  transfer flavor, no receipt-first prefill - that entry stays /new's
 *  Scan action at every width. The fields component holds no receipt
 *  upload of its own (its More-details disclosure is the note and the
 *  tags), so the panel needs no receipt wiring either. */
function CreateTransactionPanel({ onClose }: { onClose: () => void }) {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('transactions')
  const [searchParams] = useSearchParams()

  // LIVE read, not a lazy initializer: a row-copy click can re-target the
  // panel while it is open (param-only navigation never re-runs lazy
  // initializers), and the form hook's session machinery treats the
  // copyFrom change as a new seeding session.
  const copyId = intParam(searchParams, 'copy')

  // Copy-mode source fetch, the /new page's contract: keyed INSIDE the
  // ['transactions'] family so the form's own invalidations refetch it. A
  // terminal error counts as known - a failed copy fetch degrades to plain
  // create mode (the URL keeps ?copy=; the user can retry by reloading).
  const copyQuery = useQuery({
    queryKey: wsKey(workspace?.id, ['transactions', 'detail', copyId]),
    queryFn: () => transactionsApi.get(copyId!),
    enabled: copyId !== null,
  })
  const copyKnown = copyId === null || copyQuery.isSuccess || copyQuery.isError

  // open gates on the copy seed resolving, so the hook seeds exactly once
  // with the final copyFrom (no create-then-copy double seed). Default
  // validationToasts: the fields component owns inline error timing via
  // the hook's submit counter, and the toasts still fire from submit().
  const form = useTransactionForm({ open: copyKnown, copyFrom: copyQuery.data ?? null })

  // Save-as-favorite: the snapshot needs the account/category display names,
  // read from the same cache-backed list hooks the page already subscribes
  // to - no extra fetch. The panel is single-flavor (never a transfer), so
  // the snapshot type is always income/expense.
  const { data: accounts = [] } = useAccounts(false)
  const { data: workspaceCategories = [] } = useWorkspaceCategories(false)
  const [favoriteDefaults, setFavoriteDefaults] = useState<FavoriteDefaults | null>(null)

  // Snapshot the form's current values into the prompt. The name seeds from
  // the description (the prompt's editable field). The save button only
  // renders off adjustment mode, so type is income/expense here.
  const openFavoritePrompt = () => {
    const account = form.accountId !== null ? accounts.find((a) => a.id === form.accountId) : undefined
    const category = form.categoryId !== null ? workspaceCategories.find((c) => c.id === form.categoryId) : undefined
    setFavoriteDefaults({
      name: form.description,
      type: form.type === 'income' ? 'income' : 'expense',
      description: form.description,
      amount: form.amount !== '' ? form.amount : null,
      account_id: form.accountId,
      account_name: account?.name ?? null,
      category_id: form.categoryId,
      category_name: category?.name ?? null,
      note: form.note,
    })
  }

  const [confirmOpen, setConfirmOpen] = useState(false)
  // An accidental Escape/X over typed text must not lose data the /new
  // flow protects - the same unsaved-changes guard as the create page.
  const dirtyClose = () => (form.isDirty ? setConfirmOpen(true) : onClose())

  const handleAdd = async () => {
    const result = await form.submit()
    // Close only on success: validation failures keep the panel open with
    // its inline errors and toasts.
    if (result.ok) onClose()
  }

  // Copy-seed arrival hold, the /new page's skeleton idiom.
  const panel = !copyKnown ? (
    <DetailPanel title={t('form.newTitle')} onClose={dirtyClose}>
      <div className="space-y-3 pt-2" aria-hidden="true">
        <div className="h-8 bg-surface-muted rounded-sm animate-pulse" />
        <div className="h-20 bg-surface-muted rounded-sm animate-pulse" />
      </div>
    </DetailPanel>
  ) : (
    <DetailPanel
      title={t('form.newTitle')}
      onClose={dirtyClose}
      footer={
        // The footer prop pins the buttons below the scrolling body -
        // buttons inside the body would scroll out of view. The primary
        // action calls handleAdd directly (the panel owns the section
        // markup, so there is no <form> element) and is type="button" so
        // it can never submit a parent form. form.add and form.newTitle
        // for create AND copy - the panel is never edit mode.
        <div className="flex justify-end gap-2">
          <button type="button" onClick={dirtyClose} className={secondaryButtonClass}>
            {t('form.cancel')}
          </button>
          <button type="button" onClick={handleAdd} disabled={form.isSaving} className={primaryButtonClass}>
            {form.isSaving ? t('form.saving') : t('form.add')}
          </button>
        </div>
      }
    >
      {/* Keyed on the hook's session key per the fields component's host
          contract: a session change (copy re-target, open flip) remounts
          it, resetting its local state and re-firing the amount
          autoFocus. */}
      <TransactionFormFields key={form.sessionKey} form={form} onSaveFavorite={openFavoritePrompt} />
    </DetailPanel>
  )

  return (
    <>
      {panel}
      <ConfirmDialog
        isOpen={confirmOpen}
        title={t('unsavedChanges.title')}
        message={t('unsavedChanges.message')}
        confirmLabel={t('unsavedChanges.discard')}
        destructive
        onConfirm={() => {
          setConfirmOpen(false)
          onClose()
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
