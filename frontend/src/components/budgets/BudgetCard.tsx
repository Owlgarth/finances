import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { Archive, CalendarRange, PieChart, Plus, Settings, Star } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import ArchivedBadge from '../common/ArchivedBadge'
import UndoToast from '../common/UndoToast'
import BudgetBar from './BudgetBar'
import type { Budget, Cadence } from '../../types'
import { budgetsApi, reportsApi, workspacesApi } from '../../api/client'
import { wsKey, wsPlaceholder } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { usePermissions } from '../../hooks/usePermissions'
import { useMultiCurrency } from '../../hooks/useDomain'
import { getApiErrorMessage } from '../../utils/errors'
import { formatAmount, subtractAmounts } from '../../utils/format'
import { parseAmountNumber } from '../../utils/amountInput'
import { elapsedShare } from '../../utils/budgetPace'
import { recordGlyph } from '../common/IconColorPicker'

// Keys only: t() resolves at render time inside the component (a module-level
// t() would freeze the language at load time). `as const` keeps labelKey a
// literal union so t(o.labelKey) is checked against the budgets catalog.
const CADENCE_OPTIONS = [
  { value: 'monthly', labelKey: 'cadence.monthly' },
  { value: 'weeks', labelKey: 'cadence.weeks' },
  { value: 'custom', labelKey: 'cadence.custom' },
] as const

function cadenceLabelKey(cadence: Cadence) {
  return CADENCE_OPTIONS.find((o) => o.value === cadence)!.labelKey
}

// Card currency row: codes joined with a " · " separator (e.g. "USD · EUR");
// past the cap the rest collapse into a "+N" suffix so no code is ever
// truncated mid-glyph (natural wrapping is allowed, truncate is not).
const CARD_CURRENCY_CAP = 7
function formatCardCurrencyCodes(codes: string[]): string {
  const shown = codes.slice(0, CARD_CURRENCY_CAP).join(' · ')
  return codes.length > CARD_CURRENCY_CAP ? `${shown} +${codes.length - CARD_CURRENCY_CAP}` : shown
}

// Meter fill per the phone category cards' severity split (NOT the page
// currency strip's 95% scale): primary under 75%, warning from 75% up,
// negative over. The over boundary is a categorical claim, so it is an
// exact-cents sign check; the percentage itself is display-only float math.
function meterFillClass(actual: string, planned: string): string {
  const diff = subtractAmounts(actual, planned)
  if (!diff.startsWith('-') && diff !== '0.00') return 'bg-negative'
  const plannedNum = parseAmountNumber(planned) ?? 0
  const actualNum = parseAmountNumber(actual) ?? 0
  const pct = plannedNum > 0 ? (actualNum / plannedNum) * 100 : 0
  return pct >= 75 ? 'bg-warning' : 'bg-primary'
}

// Muted metadata register shared by the card's context lines (period type,
// currencies, category count).
const METADATA_LINE_CLASS = 'text-[10px] font-mono uppercase tracking-wider text-text-muted'

interface BudgetCardProps {
  budget: Budget
  /** Shows the Main chip. The page derives the main budget (the saved
      default, or the first active budget until an admin visit saves one). */
  isMain: boolean
  /** Opens the page-owned add-period modal (custom cadence only). */
  onAddPeriod: (budget: Budget) => void
}

/**
 * One budget card on the Budgets page: name row with the Main chip and the
 * per-card actions, the current period's figures per currency with a meter,
 * the category count, and a muted context line (period type, currencies).
 *
 * Self-contained: it translates itself, reads its own permissions, and owns
 * the actions that complete in place (make main, archive with undo,
 * unarchive, settings navigation). Add-period opens a page-owned surface, so
 * it arrives as a callback. Figures share the detail page's query families
 * (current-period, budget-summary, categories), so the page's invalidations
 * refresh every card with no extra wiring.
 */
export default function BudgetCard({ budget, isMain, onAddPeriod }: BudgetCardProps) {
  const { t } = useTranslation('budgets')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { canManageAccounts } = usePermissions()
  const { workspace } = useWorkspace()
  const multiCurrency = useMultiCurrency()

  // Figures need the current period. Custom cadence has no derived current
  // period (the GET 400s when no period covers today), so the query stays
  // disabled there - the same gate as the detail page and the Home widget -
  // and those cards render without figures.
  const { data: currentPeriod } = useQuery({
    queryKey: wsKey(workspace?.id, ['current-period', budget.id]),
    queryFn: () => budgetsApi.currentPeriod(budget.id),
    enabled: budget.cadence !== 'custom',
    retry: false,
  })

  const { data: summary } = useQuery({
    queryKey: wsKey(workspace?.id, ['budget-summary', budget.id, currentPeriod?.id ?? null]),
    queryFn: () => reportsApi.budgetSummary(budget.id, currentPeriod!.id),
    enabled: budget.cadence !== 'custom' && currentPeriod != null,
    // The workspace check keeps a switch from showing the previous
    // workspace's figures while the new workspace's summary loads.
    placeholderData: wsPlaceholder(workspace?.id),
  })

  const { data: categories } = useQuery({
    queryKey: wsKey(workspace?.id, ['categories', budget.id]),
    queryFn: () => budgetsApi.listCategories(budget.id),
  })

  // Make main: saves the budget as the workspace's default, which the
  // transaction form preselects. The chip moving on the cards IS the
  // feedback - no success toast. The workspace refetch repaints every
  // reader of default_budget_id, including this card's own chip.
  const makeMainMutation = useMutation({
    mutationFn: () => {
      if (workspace == null) return Promise.reject(new Error('No workspace'))
      return workspacesApi.setDefaultBudget(workspace.id, budget.id)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['workspace-current'] })
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('makeMainFailed'))),
  })

  // Archive is reversible while its toast is up, so no confirm - the Undo
  // button calls the unarchive mutation and dismisses the toast (the same
  // shape as the account archive toast in pages/AccountPage.tsx).
  const archiveMutation = useMutation({
    mutationFn: () => budgetsApi.setArchive(budget.id, false),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budgets']) })
      // Archiving the main budget clears the workspace's default_budget
      // server-side - refetch it so this card's Main chip and the list's
      // first-active auto-save drop the stale pointer instead of waiting
      // out the cache. Unarchive never restores the pointer, so it needs
      // no workspace refetch.
      queryClient.invalidateQueries({ queryKey: ['workspace-current'] })
      const toastId = `budget-archived-${budget.id}`
      toast.success(
        <UndoToast
          message={t('archived')}
          onUndo={() => {
            toast.dismiss(toastId)
            unarchiveMutation.mutate()
          }}
        />,
        { duration: 5000, id: toastId },
      )
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('archiveFailed'))),
  })

  const unarchiveMutation = useMutation({
    mutationFn: () => budgetsApi.setArchive(budget.id, true),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budgets']) })
      toast.success(t('unarchived'))
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('unarchiveFailed'))),
  })

  // Muted context line: period type first, then the currency codes. Built
  // outside JSX so the composed string never sits in an expression container.
  const periodTypeLabel =
    budget.cadence === 'weeks' ? t('everyWeeks', { count: budget.cadence_weeks ?? 0 }) : t(cadenceLabelKey(budget.cadence))
  const contextLine = budget.currency_codes.length > 0
    ? `${periodTypeLabel} · ${formatCardCurrencyCodes(budget.currency_codes)}`
    : periodTypeLabel

  const totals = Object.entries(summary?.totals ?? {})
  // Pace tick for the current period; "today" is the local calendar date.
  const paceElapsed = currentPeriod != null ? elapsedShare(currentPeriod) : null
  // Figures stay absent until their data exists - a pending query renders the
  // pulse line below instead of an empty gap (the Home widget's gate shape).
  const figuresPending = budget.cadence !== 'custom' && summary == null

  // Adjacent icon buttons: real padded hit areas instead of the shared
  // hit-area utility, whose expanded areas would overlap (responsive.md).
  // On coarse pointers they grow to the 44px floor; -my keeps the card
  // header height unchanged. View-periods is read-only (all roles);
  // add-period gates on custom cadence + admin, the same predicate as
  // BudgetDetailPage's period-management cluster. Buttons, not nested
  // Links - a Link cannot nest inside the card's Link; preventDefault +
  // stopPropagation keep the click from triggering the card's navigation.
  const actionButtonClass =
    'flex items-center justify-center p-1.5 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] pointer-coarse:-my-3 text-text-muted hover:text-text'

  return (
    <Link to={`/budgets/${budget.id}`} className="border border-border rounded-sm bg-surface p-4 hover:bg-surface-hover active:bg-surface-hover transition-colors">
      <div className="flex items-center gap-2 min-w-0">
        {recordGlyph(budget) ?? <PieChart size={16} className="text-text-muted shrink-0" />}
        {/* Archived budgets stay full cards and stay navigable - the detail
            page works for them; only the presentation is muted (badge chip
            identical to AccountsPage's). */}
        <span className={`text-sm font-medium truncate ${budget.is_active ? 'text-text' : 'text-text-muted'}`}>{budget.name}</span>
        {!budget.is_active && (
          <ArchivedBadge />
        )}
        {/* Main-budget chip: marks the budget the transaction form
            preselects. Same chip register as ArchivedBadge with the primary
            tint so the two never read as the same state. */}
        {isMain && (
          <span className="text-[9px] font-mono uppercase tracking-wider text-primary border border-primary/40 rounded-sm px-1.5 py-0.5 shrink-0">
            {t('mainChip')}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate(`/budgets/${budget.id}/periods`) }}
            className={actionButtonClass}
            title={t('cardActions.viewPeriods')}
            aria-label={t('cardActions.viewPeriodsAria', { name: budget.name })}
          >
            <CalendarRange size={13} />
          </button>
          {budget.cadence === 'custom' && canManageAccounts && (
            <button
              type="button"
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); onAddPeriod(budget) }}
              className={actionButtonClass}
              title={t('cardActions.addPeriod')}
              aria-label={t('cardActions.addPeriodAria', { name: budget.name })}
            >
              <Plus size={13} />
            </button>
          )}
          {canManageAccounts && (
            <button
              type="button"
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate(`/budgets/${budget.id}/settings`) }}
              className={actionButtonClass}
              title={t('cardActions.settings')}
              aria-label={t('cardActions.settingsAria', { name: budget.name })}
            >
              <Settings size={13} />
            </button>
          )}
          {canManageAccounts && workspace != null && budget.is_active && !isMain && (
            <button
              type="button"
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); makeMainMutation.mutate() }}
              className={actionButtonClass}
              title={t('cardActions.makeMain')}
              aria-label={t('cardActions.makeMainAria', { name: budget.name })}
            >
              <Star size={13} />
            </button>
          )}
          {/* Active cards offer archive (reversible through the toast's
              Undo); archived cards keep the restore action. */}
          {budget.is_active && canManageAccounts && (
            <button
              type="button"
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); archiveMutation.mutate() }}
              className={actionButtonClass}
              title={t('cardActions.archive')}
              aria-label={t('cardActions.archiveAria', { name: budget.name })}
            >
              <Archive size={13} />
            </button>
          )}
          {!budget.is_active && canManageAccounts && (
            <button
              type="button"
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); unarchiveMutation.mutate() }}
              className={actionButtonClass}
              title={t('cardActions.unarchive')}
              aria-label={t('cardActions.unarchiveAria', { name: budget.name })}
            >
              <Archive size={13} />
            </button>
          )}
        </span>
      </div>
      <div className={`mt-2 ${METADATA_LINE_CLASS}`}>{contextLine}</div>
      {figuresPending ? (
        // The figures chain (current period -> summary) resolves over two
        // requests; the pulse keeps the card's height stable meanwhile.
        <div className="mt-2 h-3 w-40 bg-surface-muted rounded-sm animate-pulse" />
      ) : (
        totals.length > 0 && (
          <div className="mt-2 space-y-2">
            {totals.map(([code, tot]) => (
              <div key={code} className="space-y-1">
                <p className="font-mono text-xs text-text tabular-nums">
                  {t('card.spentOf', { spent: formatAmount(tot.actual), planned: formatAmount(tot.planned) })}
                  {multiCurrency ? ` ${code}` : ''}
                  {', '}
                  {t('detail.amountLeft', { amount: formatAmount(tot.remaining) })}
                </p>
                <BudgetBar
                  spent={tot.actual}
                  planned={tot.planned}
                  fillClass={meterFillClass(tot.actual, tot.planned)}
                  elapsed={paceElapsed}
                />
              </div>
            ))}
          </div>
        )
      )}
      {categories != null && (
        <div className={`mt-2 ${METADATA_LINE_CLASS}`}>{t('card.categories', { count: categories.length })}</div>
      )}
    </Link>
  )
}
