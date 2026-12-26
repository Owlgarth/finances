import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { Archive, ArchiveRestore, ArrowLeftRight, ChevronDown, ChevronRight, Coins, MoreHorizontal, Pencil, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { accountsApi, plannedTransactionsApi, reportsApi, transactionsApi, transfersApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import type { Bookmark, PlannedTransaction, PlannedType } from '../types'
import { useMultiCurrency } from '../hooks/useDomain'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { useBookmarks } from '../hooks/useBookmarks'
import { usePermissions } from '../hooks/usePermissions'
import { useBreakpoint, useIsTouch } from '../hooks/useBreakpoint'
import { useMainScrollRestoration } from '../hooks/useMainScrollRestoration'
import { SIGN_PREFIX, signedAmountClass } from '../utils/amountStyle'
import { accountText } from '../utils/transferSide'
import { formatAmount, formatShortDate } from '../utils/format'
import { getApiErrorMessage } from '../utils/errors'
import { monthRange, toIsoDate } from '../utils/dates'
import { PAGE_SIZE_OPTIONS } from '../utils/pageSize'
import ActionSheet, { type ActionSheetAction } from '../components/common/ActionSheet'
import ArchivedBadge from '../components/common/ArchivedBadge'
import { recordGlyph } from '../components/common/IconColorPicker'
import NotFoundState from '../components/common/NotFoundState'
import OverflowMenu, { OVERFLOW_TRIGGER_CLASS } from '../components/common/OverflowMenu'
import { secondaryButtonClass } from '../components/common/formStyles'
import { listboxPanelClass } from '../components/common/listboxParts'
import PageHeader from '../components/layout/PageHeader'
import AccountRemoveSheet from '../components/accounts/AccountRemoveSheet'
import ReservedNote from '../components/accounts/ReservedNote'
import FutureBadge from '../components/common/FutureBadge'
import SetBalanceModal from '../components/accounts/SetBalanceModal'
import SaveViewMenu from '../components/bookmarks/SaveViewMenu'
import BookmarkFormModal from '../components/modals/bookmarks/BookmarkFormModal'
import { ACCOUNT_KINDS } from '../components/accounts/accountKinds'

// Trailing-chevron section-header link (the LinkedRow arrow-cell register
// without the border-l): the link affordance is the chevron cell, never
// the label alone. Icon-only, so it carries both coarse floors.
const SECTION_LINK_CLASS =
  'inline-flex items-center justify-center rounded-sm text-text-muted transition-colors hover:bg-surface-hover hover:text-text ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ' +
  'pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px]'

/** Full-page destination for a single account at every width: summary card
 * (name, currency, balance, money in/out this month), upcoming planned
 *  items, recent transactions and transfers with per-section links into the
 *  Activity tabs, and the account actions (Add / Transfer / Set balance plus
 *  an Edit / Remove overflow menu - archived rows keep Unarchive + Remove).
 *  Archived accounts render
 *  read-only with the archived badge. No side-panel host exists for accounts,
 *  so the page hosts itself on every tier. */
export default function AccountPage() {
  const { t } = useTranslation('accounts')
  const { workspace } = useWorkspace()
  // Shared filter chrome ("Save view", the trigger label) lives in the
  // transactions namespace - the established cross-page home (the
  // transfers page's second-translator precedent).
  const { t: tTx } = useTranslation('transactions')
  const { id: idParam } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { canManageAccounts, canWrite } = usePermissions()
  const multiCurrency = useMultiCurrency()
  const isTouch = useIsTouch()
  const { isTablet } = useBreakpoint()

  // Same id discipline as TransactionRecordPage: garbage reads as unset and
  // lands on the not-found state, never on a page that queries id NaN.
  const accountId = Number(idParam)
  const validId = Number.isInteger(accountId) && accountId > 0

  // 640-1023: MainLayout's <main> is the scroll container and a content
  // swap clamps it; the hook saves/restores its scrollTop per pathname.
  useMainScrollRestoration(isTablet)

  // Account detail - keyed INSIDE the ['accounts'] family (the
  // ['transactions', 'detail', id] precedent) so every existing
  // ['accounts']-prefix invalidation (form save, archive, delete, the list
  // page's mutations) refetches it for free.
  const accountQuery = useQuery({
    queryKey: wsKey(workspace?.id, ['accounts', 'detail', accountId]),
    queryFn: () => accountsApi.get(accountId),
    enabled: validId,
  })
  const account = accountQuery.data

  // Balance - the SHARED ['current-balances', is_archived] entry: the exact
  // key the Accounts list (showArchived variant), Sidebar and Dashboard
  // hold, so the rendered balance matches them by construction and every
  // existing ['current-balances'] invalidation (set-balance, form save,
  // transaction and transfer saves) refreshes it with zero extra wiring.
  // The flag follows the account: archived rows exist only in the
  // include_archived=true entry.
  const { data: balances } = useQuery({
    queryKey: wsKey(workspace?.id, ['current-balances', account?.is_archived ?? false]),
    queryFn: () => reportsApi.currentBalances(account!.is_archived),
    enabled: !!account,
  })
  // The shared-entry balance for this account, when the entry has loaded.
  const figures = balances?.accounts.find((r) => r.account_id === accountId)

  // Money in/out for the current month: transactions grouped by type over
  // the calendar-month bounds. income/expense are the in/out figures;
  // transfers are excluded by construction (they have their own endpoint
  // and section) and adjustments land in neither income nor expense.
  // Keyed inside the ['transactions'] family (the list page's totals
  // precedent). group_by=type fills the response's `totals` list (by_type
  // stays null there) - the list page's strip reads the same field.
  const { from: monthFrom, to: monthTo } = monthRange(new Date().getFullYear(), new Date().getMonth())
  const { data: totalsData } = useQuery({
    queryKey: wsKey(workspace?.id, ['transactions', 'totals', 'account', accountId, monthFrom, monthTo]),
    queryFn: () => transactionsApi.getTotals({ account_id: [accountId], date_from: monthFrom, date_to: monthTo, group_by: 'type' }),
    enabled: !!account,
  })
  const totalsByType = new Map(
    (totalsData?.totals ?? []).filter((r) => r.currency === account?.currency_code).map((r) => [r.group, r.total]),
  )

  // Upcoming planned: pending items in the next 30 days, earliest first,
  // 3 max. Keyed inside the ['planned'] family so pay/skip/edit
  // invalidations refetch.
  const plannedFrom = toIsoDate(new Date())
  const plannedTo = toIsoDate(new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + 30))
  const { data: planned } = useQuery({
    queryKey: wsKey(workspace?.id, ['planned', 'account', accountId, plannedFrom, plannedTo]),
    queryFn: () => plannedTransactionsApi.getAll({ status: 'pending', account_id: [accountId], start_date: plannedFrom, end_date: plannedTo, ordering: 'planned_date', page_size: PAGE_SIZE_OPTIONS[0] }),
    enabled: !!account,
  })

  // Latest 5 transactions / transfers on this account (the transfers
  // endpoint takes a single-id account_id). Both keyed inside their
  // families.
  const { data: transactions, isLoading: txLoading } = useQuery({
    queryKey: wsKey(workspace?.id, ['transactions', 'recent', 'account', accountId]),
    queryFn: () => transactionsApi.getAll({ account_id: [accountId], ordering: '-date', page_size: PAGE_SIZE_OPTIONS[0] }),
    enabled: !!account,
  })
  const { data: transfers } = useQuery({
    queryKey: wsKey(workspace?.id, ['transfers', 'account', accountId]),
    queryFn: () => transfersApi.getAll({ account_id: accountId, page_size: PAGE_SIZE_OPTIONS[0] }),
    enabled: !!account,
  })

  // The backend page-size allowlist starts at PAGE_SIZE_OPTIONS[0]
  // (anything off the list is rejected with a 422), so the three requests
  // above take the floor and each section's cap (3 upcoming, 5
  // transactions, 5 transfers) is a client-side slice - the dashboard
  // widgets' pattern.
  const plannedItems = (planned?.items ?? []).slice(0, 3)
  const transactionItems = (transactions?.items ?? []).slice(0, 5)
  const transferItems = (transfers?.items ?? []).slice(0, 5)

  const [setBalanceOpen, setSetBalanceOpen] = useState(false)
  const [removeOpen, setRemoveOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false) // touch overflow sheet only

  // Bookmark capture/edit of this account view (mount-per-use modal; the
  // account page hosts the Save view popover itself - the filter hosts
  // live on the list pages). Account bookmarks carry no params, so the
  // view always matches its bookmark: the menu offers edit-when-saved or
  // plain save, never update-in-place (the account target is fixed; there
  // is nothing to update with "these filters").
  const [bookmarkModal, setBookmarkModal] =
    useState<{ mode: 'create' } | { mode: 'edit'; bookmark: Bookmark } | null>(null)
  const { data: bookmarks = [] } = useBookmarks()
  const matchedAccountBookmark =
    bookmarks.find((b) => b.kind === 'account' && b.account_id === accountId) ?? null

  // The Save view popover: one document bubble listener while open -
  // outside mousedown closes it (keeping focus when the press landed on a
  // focusable element), Escape is consumed so nothing beneath the menu
  // reacts, and the close path runs through a latest-ref so a dismissal
  // never fires a stale trigger refocus.
  const [saveViewOpen, setSaveViewOpen] = useState(false)
  const saveViewWrapRef = useRef<HTMLDivElement>(null)
  const saveViewTriggerRef = useRef<HTMLButtonElement>(null)
  const closeSaveView = (refocus = true) => {
    setSaveViewOpen(false)
    // Deferred past the mousedown default action: a focus call issued
    // inside a mousedown listener is clobbered by the browser's own focus
    // move, so the return focus lands one macrotask later.
    if (refocus) setTimeout(() => saveViewTriggerRef.current?.focus(), 0)
  }
  const closeSaveViewRef = useRef(closeSaveView)
  useEffect(() => {
    closeSaveViewRef.current = closeSaveView
  })
  useEffect(() => {
    if (!saveViewOpen) return
    const handleMouseDown = (e: MouseEvent) => {
      if (saveViewWrapRef.current && !saveViewWrapRef.current.contains(e.target as Node)) {
        const target = e.target as HTMLElement | null
        const focusable = target && target.closest('button, a, input, select, textarea, [tabindex]:not([tabindex="-1"])')
        closeSaveViewRef.current(!focusable)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Consumed Escape: nothing beneath this menu reacts to the press.
      e.preventDefault()
      e.stopPropagation()
      closeSaveViewRef.current()
    }
    document.addEventListener('mousedown', handleMouseDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleMouseDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [saveViewOpen])

  // Archive and delete (with the archive notice and its Undo) live inside
  // the remove sheet; the page keeps only the direct Unarchive entry for
  // archived rows.
  const unarchiveMutation = useMutation({
    mutationFn: (id: number) => accountsApi.setArchive(id, false),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['accounts']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['current-balances']) })
      toast.success(t('accountPage.toast.unarchived'))
    },
    // This direction is un-archive, so the failure copy stays
    // direction-neutral (the archive direction keeps toast.archiveFailed).
    onError: (error) => toast.error(getApiErrorMessage(error, t('toast.updateFailed'))),
  })

  if (!validId || accountQuery.isError) {
    // Foreign, deleted or garbage id: say so with a link to the list -
    // never an empty page with working fields.
    return (
      <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
        <PageHeader title={t('accountPage.title')} backTo="/accounts" showAccountActions />
        <NotFoundState linkTo="/accounts" linkLabel={t('accountPage.backToAccounts')} />
      </div>
    )
  }

  if (accountQuery.isLoading || !account) {
    // Hold, never flash: the page has no correct empty state while the
    // row loads.
    return (
      <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
        <PageHeader title={t('accountPage.title')} backTo="/accounts" showAccountActions />
        <div className="space-y-3 pt-2" aria-hidden="true">
          <div className="h-24 bg-surface-muted rounded-sm animate-pulse" />
          <div className="h-32 bg-surface-muted rounded-sm animate-pulse" />
        </div>
      </div>
    )
  }

  // Overflow menu entries: active accounts get Edit + Remove (the sheet
  // decides archive vs delete from the account's usage); archived rows are
  // read-only apart from Unarchive + Remove. Edit opens the routed form
  // (/accounts/:id/edit): a full page below 1024px, the accounts list's
  // side panel at 1024px and up - never a second way to edit the same
  // record.
  const menuActions: ActionSheetAction[] = [
    ...(!account.is_archived
      ? [{ label: t('accountCard.edit'), icon: Pencil, onSelect: () => navigate(`/accounts/${account.id}/edit`) }]
      : [{ label: t('accountCard.unarchive'), icon: ArchiveRestore, onSelect: () => unarchiveMutation.mutate(account.id) }]),
    {
      label: t('accountCard.remove'),
      icon: Archive,
      onSelect: () => setRemoveOpen(true),
    },
  ]

  const Icon = ACCOUNT_KINDS[account.type].icon
  // Fallback to the opening balance while the shared balances entry is
  // still in flight (the Accounts list card does the same); derived here
  // so account's post-guard narrowing applies.
  const balance = figures?.balance ?? account.opening_balance
  // Hoisted out of the JSX below: the literal-string lint flags string
  // literals inside JSX expression containers, and these map keys are
  // data sentinels, not UI text.
  const monthIn = totalsByType.get('income') ?? '0'
  const monthOut = totalsByType.get('expense') ?? '0'
  // Hoisted out of the JSX like the labels above (the literal-string lint).
  const tSaveViewLabel = tTx('listFilters.saveView')

  // Seen from one account, a planned transfer has a direction.
  const directionHere = (item: PlannedTransaction): PlannedType => {
    if (item.type !== 'transfer') return item.type
    return item.to_account_id === account.id ? 'income' : 'expense'
  }

  return (
    <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
      <PageHeader
        title={account.name}
        backTo="/accounts"
        showAccountActions
        actions={
          // One wrapping group: PageHeader's actions container does not
          // wrap, so the payload owns the wrapping that keeps four
          // buttons stacking cleanly at 375px instead of overflowing.
          <div className="flex flex-wrap items-center gap-2">
            {/* Save view: bookmark this account (no page defaults exist
                here, so the menu is the bookmark row alone). The popover
                hosts the same SaveViewMenu rows as the list pages'
                toolbar. */}
            <div ref={saveViewWrapRef} className="relative shrink-0">
              <button
                ref={saveViewTriggerRef}
                type="button"
                aria-haspopup="menu"
                aria-expanded={saveViewOpen}
                onClick={() => setSaveViewOpen((o) => !o)}
                className={`${secondaryButtonClass} shrink-0`}
              >
                {tSaveViewLabel}{' '}
                <ChevronDown
                  size={12}
                  className={`inline ml-1 transition-transform ${saveViewOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>
              {saveViewOpen && (
                <div role="menu" aria-label={tSaveViewLabel} className={`${listboxPanelClass} z-popover right-0 py-1`}>
                  <SaveViewMenu
                    variant="menu"
                    defaults={null}
                    matched={matchedAccountBookmark}
                    openedFrom={null}
                    actions={{
                      onCreate: () => {
                        closeSaveView(false)
                        setBookmarkModal({ mode: 'create' })
                      },
                      onEdit: (bookmark) => {
                        closeSaveView(false)
                        setBookmarkModal({ mode: 'edit', bookmark })
                      },
                      // Unreachable: openedFrom stays null here (account
                      // bookmarks have no filters to update with).
                      onUpdate: () => {},
                    }}
                  />
                </div>
              )}
            </div>
            {canWrite && !account.is_archived && (
              <>
                <button type="button" onClick={() => navigate(`/new?account=${account.id}`)} className={secondaryButtonClass}>
                  <Plus size={13} className="inline mr-1" /> {t('accountPage.actions.add')}
                </button>
                <button type="button" onClick={() => navigate(`/new?type=transfer&account=${account.id}`)} className={secondaryButtonClass}>
                  <ArrowLeftRight size={13} className="inline mr-1" /> {t('actions.transfer')}
                </button>
              </>
            )}
            {canManageAccounts && !account.is_archived && (
              <button type="button" onClick={() => setSetBalanceOpen(true)} className={secondaryButtonClass}>
                <Coins size={13} className="inline mr-1" /> {t('accountCard.setBalance')}
              </button>
            )}
            {canManageAccounts &&
              (isTouch ? (
                <button type="button" onClick={() => setMenuOpen(true)} aria-label={t('accountPage.actions.more')} className={OVERFLOW_TRIGGER_CLASS}>
                  <MoreHorizontal size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>
              ) : (
                <OverflowMenu label={t('accountPage.actions.more')} actions={menuActions} />
              ))}
          </div>
        }
      />

      <div className="border border-border rounded-sm bg-surface p-4">
        <div className="flex items-center gap-2 min-w-0">
          {/* The account's chosen glyph, else the kind icon (the shared
              account option builder's idiom). */}
          {recordGlyph(account) ?? <Icon size={16} className="text-text-muted shrink-0" />}
          <span className="text-sm font-medium text-text truncate">{account.name}</span>
          {/* Muted text mark, never color alone: the figure stays out of
              the workspace totals (the sidebar's account sub-row idiom). */}
          {account.exclude_from_totals && (
            <span className="text-[10px] text-text-muted min-w-0 truncate">{t('leftOut')}</span>
          )}
          {account.is_archived && <ArchivedBadge />}
        </div>
        {/* Currency renders as the amount SUFFIX in multi-currency
            workspaces only - the Sidebar/Dashboard idiom, not the Accounts
            card ternary (which shows the code in single-currency
            workspaces). */}
        <div className="mt-3 font-mono text-base text-text">
          {formatAmount(balance)} {multiCurrency ? account.currency_code : ''}
        </div>
        <ReservedNote balance={balance} reserved={figures?.reserved} incoming={figures?.incoming} />
        {/* In/out in normal text color - color-positive/negative are
            reserved for fills/bars/icons, never text under 24px on light
            surfaces. */}
        <div className="mt-3 grid grid-cols-2 gap-3">
          <div>
            <div className="text-[11px] font-medium uppercase tracking-wider text-text-muted">{t('accountPage.thisMonthIn')}</div>
            <div className="font-mono text-sm text-text">
              {formatAmount(monthIn)} {multiCurrency ? account.currency_code : ''}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium uppercase tracking-wider text-text-muted">{t('accountPage.thisMonthOut')}</div>
            <div className="font-mono text-sm text-text">
              {formatAmount(monthOut)} {multiCurrency ? account.currency_code : ''}
            </div>
          </div>
        </div>
      </div>

      {plannedItems.length > 0 && (
        <section className="mt-6">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-medium text-text">{t('accountPage.sections.upcoming')}</h2>
            <Link to={`/planned?account=${account.id}`} aria-label={t('accountPage.sections.viewAllPlanned', { name: account.name })} className={SECTION_LINK_CLASS}>
              <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
            </Link>
          </div>
          {/* Plain rows - no per-item route exists for planned items. */}
          <div className="border border-border rounded-sm bg-surface divide-y divide-border">
            {plannedItems.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="text-text truncate">{item.name}</div>
                  <div className="text-[10px] font-mono text-text-muted truncate">
                    {[formatShortDate(item.planned_date), item.type === 'transfer' ? accountText(item) : null].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <span className={`font-mono whitespace-nowrap ${signedAmountClass(item.type)}`}>
                  {SIGN_PREFIX[directionHere(item)]}
                  {formatAmount(item.amount)} {multiCurrency ? item.currency_code : ''}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="mt-6">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-medium text-text">{t('accountPage.sections.transactions')}</h2>
          <Link to={`/transactions?account=${account.id}`} aria-label={t('accountPage.sections.viewAllTransactions', { name: account.name })} className={SECTION_LINK_CLASS}>
            <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
          </Link>
        </div>
        {txLoading ? (
          <div className="space-y-2">{[0, 1].map((i) => <div key={i} className="h-6 bg-surface-muted rounded-sm animate-pulse" />)}</div>
        ) : transactionItems.length === 0 ? (
          <p className="text-sm text-text-muted">{t('accountPage.empty.transactions')}</p>
        ) : (
          <div className="border border-border rounded-sm bg-surface divide-y divide-border">
            {transactionItems.map((tx) => (
              <Link key={tx.id} to={`/transactions/${tx.id}`} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm hover:bg-surface-hover transition-colors">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-text">{tx.description}</span>
                    <FutureBadge date={tx.date} incoming={tx.type === 'income'} />
                  </div>
                  <div className="text-[10px] font-mono text-text-muted">{formatShortDate(tx.date)}</div>
                </div>
                <span className={`font-mono whitespace-nowrap ${signedAmountClass(tx.type)}`}>
                  {tx.type === 'expense' ? '−' : tx.type === 'income' ? '+' : ''}{formatAmount(tx.amount)} {multiCurrency ? tx.currency_code : ''}
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>

      {transferItems.length > 0 && (
        <section className="mt-6">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-medium text-text">{t('accountPage.sections.transfers')}</h2>
            <Link to={`/transfers?account=${account.id}`} aria-label={t('accountPage.sections.viewAllTransfers', { name: account.name })} className={SECTION_LINK_CLASS}>
              <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
            </Link>
          </div>
          {/* Plain rows this pass - row navigation arrives with the
              transfer record route. Mirrors the Accounts list's
              recent-transfers row minus the repeat button. */}
          <div className="border border-border rounded-sm bg-surface divide-y divide-border">
            {transferItems.map((row) => (
              <div key={row.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="text-text truncate">
                    {row.from_account_name} → {row.to_account_name}
                    {row.description && <span className="text-text-muted"> · {row.description}</span>}
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[10px] text-text-muted">
                    {formatShortDate(row.date)}
                    <FutureBadge date={row.date} incoming={row.from_account_id !== account.id} />
                  </div>
                </div>
                <span className="font-mono text-text text-right whitespace-nowrap">
                  {formatAmount(row.from_amount)} {row.from_currency_code}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Mount-per-use (the Accounts list's set-balance wiring). */}
      {setBalanceOpen && <SetBalanceModal open onClose={() => setSetBalanceOpen(false)} account={account} />}
      {/* Remove - the same sheet the accounts list uses. Mount-per-use;
          the delete's aftermath here is the trip back to the list
          (replace keeps the dead URL out of Back's path). */}
      {removeOpen && (
        <AccountRemoveSheet
          account={account}
          onClose={() => setRemoveOpen(false)}
          onDeleted={() => navigate('/accounts', { replace: true })}
        />
      )}
      {/* Bookmark create/edit - mount-per-use; create seeds the name from
          the account. */}
      {bookmarkModal && (
        <BookmarkFormModal
          accountContext={bookmarkModal.mode === 'create'
            ? { accountId: account.id, accountName: account.name }
            : null}
          bookmark={bookmarkModal.mode === 'edit' ? bookmarkModal.bookmark : null}
          onClose={() => setBookmarkModal(null)}
        />
      )}
      {/* Touch overflow sheet - the fine-pointer popover lives inside
          OverflowMenu. */}
      {isTouch && (
        <ActionSheet open={menuOpen} onClose={() => setMenuOpen(false)} title={account.name} actions={menuActions} />
      )}
    </div>
  )
}
