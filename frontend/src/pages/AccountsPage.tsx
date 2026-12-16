import { useState } from 'react'
import { Link, Navigate, useMatch, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { Plus, ArrowLeftRight, ChevronDown, ChevronRight, ChevronUp, MoreHorizontal } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { accountsApi, reportsApi, transfersApi } from '../api/client'
import type { Account } from '../types'
import { useEnabledCurrencies, useMultiCurrency } from '../hooks/useDomain'
import { usePermissions } from '../hooks/usePermissions'
import { useBreakpoint } from '../hooks/useBreakpoint'
import { recordGlyph } from '../components/common/IconColorPicker'
import { formatAmount } from '../utils/format'
import { getApiErrorMessage } from '../utils/errors'
import ArchivedBadge from '../components/common/ArchivedBadge'
import AccountFormPanel from '../components/accounts/AccountFormPanel'
import AccountRemoveSheet from '../components/accounts/AccountRemoveSheet'
import { ACCOUNT_KINDS } from '../components/accounts/accountKinds'
import SplitView from '../components/layout/SplitView'
import PageHeader from '../components/layout/PageHeader'
import { primaryButtonClass, secondaryButtonClass } from '../components/common/formStyles'

// Reorder-row chevrons: adjacent icon buttons with real padded hit areas -
// the shared hit-area utility's expanded areas would overlap the neighbor.
// Coarse pointers grow them to the 44px floor and the negative vertical
// margin keeps the row height unchanged. Keep in sync with the identical
// chevronButtonClass in pages/BookmarksPage.tsx (the second copy of this
// recipe; promote to a shared module at the third).
const chevronButtonClass =
  'flex items-center justify-center p-1.5 rounded-none pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] pointer-coarse:-my-2 ' +
  'text-text-muted hover:text-text hover:bg-surface-hover transition-colors disabled:opacity-30 disabled:cursor-not-allowed ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

// Icon action inside the card's Link: the handler preventDefaults and
// stops propagation so the click never triggers the card's navigation.
// Real padded hit area (the shared hit-area utility would let the enlarged
// area overlap the card edge); coarse floors with a negative vertical
// margin keep the card header height unchanged.
const cardActionButtonClass =
  'flex items-center justify-center p-1.5 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] pointer-coarse:-my-3 ' +
  'text-text-muted hover:text-text transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

export default function AccountsPage() {
  const { t } = useTranslation('accounts')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { canManageAccounts, canWrite } = usePermissions()
  const multiCurrency = useMultiCurrency()
  const { isDesktop } = useBreakpoint()
  const { data: currencies = [] } = useEnabledCurrencies()
  const [showArchived, setShowArchived] = useState(false)

  // Reorder mode: a local draft of the active rows that the chevrons
  // mutate; Done submits the whole id list in one request, Cancel (or any
  // exit) discards the draft untouched.
  const [reordering, setReordering] = useState(false)
  const [orderDraft, setOrderDraft] = useState<Account[]>([])
  // The card whose remove sheet is open (mount-per-use).
  const [removeTarget, setRemoveTarget] = useState<Account | null>(null)

  const { data: accounts = [], isLoading } = useQuery({
    queryKey: ['accounts', showArchived],
    queryFn: () => accountsApi.list(showArchived),
  })
  const { data: balances } = useQuery({
    queryKey: ['current-balances', showArchived],
    queryFn: () => reportsApi.currentBalances(showArchived),
  })
  const { data: transfers } = useQuery({
    queryKey: ['transfers'],
    queryFn: () => transfersApi.getAll({ page_size: 10 }),
  })

  const balanceByAccount = new Map((balances?.accounts ?? []).map((r) => [r.account_id, r.balance]))
  // Cards stay in the API's (display_order, name) order - the user's own
  // ordering, which reorder mode rewrites. Only the per-currency totals
  // re-sort into enabled-currency creation order (the workspace's primary
  // first); unknown codes sort last.
  const rank = new Map(currencies.map((c, i) => [c.code, i]))
  const currencyTotals = Object.entries(balances?.totals ?? {}).sort(
    (a, b) =>
      (rank.get(a[0]) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b[0]) ?? Number.MAX_SAFE_INTEGER),
  )
  const activeAccounts = accounts.filter((a) => !a.is_archived)

  // At 1024px and up this page hosts the account form in its side panel;
  // the open form is the PATH (/accounts/new, /accounts/:id/edit), so the
  // same routes render the full-page form below 1024 (App.tsx's route
  // wrapper). Garbage ids read as null: no panel. The form is a
  // manage-gated surface: a member without the manage role deep-linking
  // to a form route sees the plain list.
  const newMatch = useMatch('/accounts/new') !== null
  const editMatch = useMatch('/accounts/:id/edit')
  const editPathOpen = editMatch !== null
  const editId =
    editMatch !== null && /^\d+$/.test(editMatch.params.id ?? '') ? Number(editMatch.params.id) : null
  const createOpen = isDesktop && canManageAccounts && newMatch
  const editOpen = isDesktop && canManageAccounts && editPathOpen
  // The panel's own cache entry; only its error flag is read here - the
  // panel reads the row through the same ['accounts', 'detail', id] key.
  const editQuery = useQuery({
    queryKey: ['accounts', 'detail', editId],
    queryFn: () => accountsApi.get(editId!),
    enabled: editOpen,
  })
  // An edit account that cannot load (garbage, foreign or deleted id) has
  // no form to show: the list closes the panel. Below 1024 the full-page
  // form carries the not-found state for the same cases instead.
  const editUnloadable = editOpen && (editId === null || editQuery.isError)
  // Panel close (X, Escape, Cancel, the unsaved-changes confirm, or a
  // successful save): the list path, replace keeping the form URL out of
  // Back's path. The list keeps no URL params of its own.
  const closePanel = () => navigate('/accounts', { replace: true })

  const reorderMutation = useMutation({
    mutationFn: (ids: number[]) => accountsApi.reorder(ids),
    onSuccess: () => {
      // The sidebar, Home and every account picker read the same
      // ['accounts'] entries - the invalidation refetch is the whole
      // wiring. The reordered grid returning IS the feedback, so no
      // success toast; the API's message covers the mismatch failure.
      queryClient.invalidateQueries({ queryKey: ['accounts'] })
      setReordering(false)
      setOrderDraft([])
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('toast.reorderFailed'))),
  })

  // The create form is a routed surface at every width: below 1024px the
  // /accounts/new route renders the full-page form, at 1024px and up this
  // list hosts it in the side panel (the route wrapper picks the host).
  const openNew = () => navigate('/accounts/new')

  // The transfer entry is the /new page with type=transfer at every width
  // (the transfers list owns the panel surface at 1024+).
  const handleTransfer = () => navigate('/new?type=transfer')

  const enterReorder = () => {
    setOrderDraft(activeAccounts)
    setReordering(true)
  }

  const exitReorder = () => {
    setReordering(false)
    setOrderDraft([])
  }

  const moveDraftRow = (index: number, direction: 'up' | 'down') => {
    setOrderDraft((rows) => {
      const target = direction === 'up' ? index - 1 : index + 1
      if (target < 0 || target >= rows.length) return rows
      const next = [...rows]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  return (
    <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
      <PageHeader
        title={t('title')}
        actions={
          reordering ? (
            <>
              <button type="button" onClick={exitReorder} className={secondaryButtonClass}>
                {t('formActions.cancel')}
              </button>
              <button
                type="button"
                onClick={() => reorderMutation.mutate(orderDraft.map((a) => a.id))}
                disabled={reorderMutation.isPending}
                className={primaryButtonClass}
              >
                {t('reorder.done')}
              </button>
            </>
          ) : (
            <>
              {/* Hidden on phones (the FAB owns creation there); every wider
                  tier navigates to the /new page with type=transfer. */}
              {canWrite && (
                <button type="button" onClick={handleTransfer} className={`${secondaryButtonClass} max-sm:hidden`}>
                  <ArrowLeftRight size={13} className="inline mr-1" /> {t('actions.transfer')}
                </button>
              )}
              {canManageAccounts && (
                <button onClick={openNew} className={primaryButtonClass}>
                  <Plus size={13} className="inline mr-1" /> {t('form.titleCreate')}
                </button>
              )}
              {canManageAccounts && activeAccounts.length > 1 && (
                <button type="button" onClick={enterReorder} className={secondaryButtonClass}>
                  {t('reorder.start')}
                </button>
              )}
            </>
          )
        }
        showAccountActions
      />

      {/* The one-sentence account explainer, page-top placement; the empty
          state repeats it for the no-accounts view. */}
      {!isLoading && accounts.length > 0 && (
        <p className="mb-4 max-w-xl text-sm text-text-muted">{t('explainer')}</p>
      )}

      {/* An unloadable edit form has no panel to show; replace keeps the
          dead URL out of Back's path. */}
      {editUnloadable && <Navigate to="/accounts" replace />}

      {/* The cards grid always rides the split's list slot: with no panel
          open the wrapper renders the list unchanged, so one stable tree
          spans the 1024px crossing. The header, the explainer and the
          rows below keep the page's full width. */}
      <SplitView
        list={
          isLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {[0, 1].map((i) => <div key={i} className="h-24 bg-surface-muted rounded-sm animate-pulse" />)}
            </div>
          ) : accounts.length === 0 ? (
            <div className="max-w-md text-sm text-text-muted">
              <p>{t('explainer')}</p>
              {/* The create entry as a text-styled action line, not a second
                  copy of the header button. */}
              {canManageAccounts && (
                <button
                  type="button"
                  onClick={openNew}
                  className="mt-2 inline-flex items-center gap-1 rounded-sm text-sm font-medium text-primary transition-colors hover:text-primary-hover touch-hit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                >
                  <Plus size={14} aria-hidden="true" /> {t('emptyAddFirst')}
                </button>
              )}
            </div>
          ) : (
        <>
          {/* Per-currency totals above the grid: one line per enabled
              currency in creation order. Currency renders as the amount
              SUFFIX in multi-currency workspaces only (the
              Sidebar/Dashboard idiom). Totals are display-only strings
              from the balances response - formatAmount, never
              arithmetic. */}
          {currencyTotals.length > 0 && (
            <div className="mb-4 space-y-1 text-sm font-mono text-text">
              {currencyTotals.map(([code, total]) => (
                <div key={code} className="whitespace-nowrap">
                  <span className="sr-only">{t('totals.label')} </span>
                  {formatAmount(total)} {multiCurrency ? code : ''}
                </div>
              ))}
            </div>
          )}
          {reordering ? (
            /* Reorder rows: not links - the chevrons own the row, and
                Done saves the draft's id order in one request. */
            <div className="border border-border rounded-sm bg-surface divide-y divide-border">
              {orderDraft.map((account, index) => {
                const Icon = ACCOUNT_KINDS[account.type].icon
                return (
                  <div key={account.id} className="flex items-center gap-3 px-4 py-3 text-sm">
                    {recordGlyph(account) ?? <Icon size={16} className="text-text-muted shrink-0" />}
                    <div className="min-w-0 flex-1">
                      <div className="text-text truncate">{account.name}</div>
                      <div className="text-xs text-text-muted truncate">
                        {t('card.kindAndCurrency', { kind: t(ACCOUNT_KINDS[account.type].labelKey), code: account.currency_code })}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => moveDraftRow(index, 'up')}
                        disabled={index === 0}
                        title={t('reorder.moveUpAria', { name: account.name })}
                        aria-label={t('reorder.moveUpAria', { name: account.name })}
                        className={chevronButtonClass}
                      >
                        <ChevronUp size={14} strokeWidth={1.5} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveDraftRow(index, 'down')}
                        disabled={index === orderDraft.length - 1}
                        title={t('reorder.moveDownAria', { name: account.name })}
                        aria-label={t('reorder.moveDownAria', { name: account.name })}
                        className={chevronButtonClass}
                      >
                        <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {accounts.map((account) => {
                const Icon = ACCOUNT_KINDS[account.type].icon
                const balance = balanceByAccount.get(account.id) ?? account.opening_balance
                return (
                  <Link
                    key={account.id}
                    to={`/accounts/${account.id}`}
                    className="block border border-border rounded-sm bg-surface p-4 transition-colors cursor-pointer hover:bg-surface-hover active:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {recordGlyph(account) ?? <Icon size={16} className="text-text-muted shrink-0" />}
                      <span className="text-sm font-medium text-text truncate">{account.name}</span>
                      {account.is_archived && (
                        <ArchivedBadge />
                      )}
                      {/* Marks the account a new transaction in this
                          currency preselects - the budget card's main-chip
                          register: small bordered mono mark, never color
                          alone. */}
                      {account.is_default_for_currency && (
                        <span className="text-[9px] font-mono uppercase tracking-wider text-primary border border-primary/40 rounded-sm px-1.5 py-0.5 shrink-0">
                          {t('card.defaultChip')}
                        </span>
                      )}
                      {/* Muted text mark, never color alone: the balance below
                          stays out of the per-currency totals. */}
                      {account.exclude_from_totals && (
                        <span className="text-[11px] text-text-muted shrink-0">{t('leftOut')}</span>
                      )}
                      <div className="ml-auto flex items-center shrink-0">
                        {/* The remove entry lives on active cards only -
                            an archived account's View / Unarchive / Delete
                            sit on its own page. A button, never a nested
                            Link; preventDefault + stopPropagation keep the
                            click off the card's navigation. */}
                        {!account.is_archived && canManageAccounts && (
                          <button
                            type="button"
                            aria-label={t('accountPage.actions.more')}
                            className={cardActionButtonClass}
                            onClick={(e) => {
                              e.preventDefault()
                              e.stopPropagation()
                              setRemoveTarget(account)
                            }}
                          >
                            <MoreHorizontal size={16} strokeWidth={1.5} aria-hidden="true" />
                          </button>
                        )}
                        {/* Tap cue on phones only (CSS-gated; the whole
                            card is the tap target). */}
                        <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" className="text-text-muted shrink-0 hidden max-sm:block" />
                      </div>
                    </div>
                    {/* The kind in words beside the currency code, one
                        muted line under the name row. */}
                    <div className="mt-1.5 text-xs text-text-muted truncate">
                      {t('card.kindAndCurrency', { kind: t(ACCOUNT_KINDS[account.type].labelKey), code: account.currency_code })}
                    </div>
                    {/* Currency renders as the amount SUFFIX in multi-currency
                        workspaces only - the Sidebar/Dashboard idiom. */}
                    <div className="mt-3 font-mono text-base text-text whitespace-nowrap">
                      {formatAmount(balance)} {multiCurrency ? account.currency_code : ''}
                    </div>
                  </Link>
                )
              })}
            </div>
          )}
        </>
        )
        }
        panel={
          createOpen ? (
            <AccountFormPanel mode="create" accountId={null} onClose={closePanel} />
          ) : editOpen && !editUnloadable ? (
            <AccountFormPanel mode="edit" accountId={editId} onClose={closePanel} />
          ) : null
        }
      />

      <div className="mt-4">
        <label className="inline-flex items-center gap-2 text-xs text-text-muted cursor-pointer max-sm:min-h-[44px]">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          {t('showArchivedLabel')}
        </label>
      </div>

      {/* The transfers surface itself (with repeat affordances) lives on
          the Transfers tab; this row is the way in, chevron-cued like
          LinkedRow's trailing cell. */}
      {(transfers?.items.length ?? 0) > 0 && (
        <Link
          to="/transfers"
          className="mt-8 flex items-center justify-between border border-border rounded-sm bg-surface px-4 py-2.5 text-sm text-text transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus pointer-coarse:min-h-[44px]"
        >
          {t('recentTransfers.viewAll')}
          <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" className="text-text-muted shrink-0" />
        </Link>
      )}

      {/* Remove - the same sheet the account page uses. Mount-per-use:
          rendered only while a card is latched. */}
      {removeTarget && (
        <AccountRemoveSheet account={removeTarget} onClose={() => setRemoveTarget(null)} />
      )}
    </div>
  )
}
