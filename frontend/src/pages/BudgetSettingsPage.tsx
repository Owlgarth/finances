import { useState } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { budgetsApi, workspacesApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import type { BudgetInput } from '../api/client'
import type { Budget, BudgetUsage, Cadence } from '../types'
import { useBudgets, useEnabledCurrencies } from '../hooks/useDomain'
import { useIsTouch } from '../hooks/useBreakpoint'
import { usePermissions } from '../hooks/usePermissions'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { getApiErrorMessage } from '../utils/errors'
import { formatFullDate } from '../utils/format'
import { todayIsoDate } from '../utils/dates'
import Modal from '../components/common/Modal'
import Select from '../components/common/Select'
import Switch from '../components/common/Switch'
import DatePicker from '../components/DatePicker'
import IconColorPicker from '../components/common/IconColorPicker'
import UndoToast from '../components/common/UndoToast'
import BudgetCurrencyChecklist from '../components/currencies/BudgetCurrencyChecklist'
import AddCurrenciesSheet from '../components/currencies/AddCurrenciesSheet'
import PageHeader from '../components/layout/PageHeader'
import {
  inputClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
  destructiveButtonClass,
  solidNegativeButtonClass,
} from '../components/common/formStyles'

// Keys only: t() resolves at render time inside the component (a module-level
// t() would freeze the language at load time). `as const` keeps labelKey a
// literal union so t(o.labelKey) is checked against the budgets catalog - the
// same wire values the cards' cadence line uses.
const PERIOD_TYPE_OPTIONS = [
  { value: 'monthly', labelKey: 'cadence.monthly' },
  { value: 'weeks', labelKey: 'cadence.weeks' },
  { value: 'custom', labelKey: 'cadence.custom' },
] as const

// The day after an ISO date, as an ISO date (local, no TZ shifts). Second
// consumer of BudgetDetailPage's local helper - copied rather than extracted
// while there are only two.
function nextDayIso(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const next = new Date(y, m - 1, d + 1)
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`
}

// Save-feedback row shared by the two editing sections: one primary button,
// right-aligned (the profile settings' per-section register).
function SectionSaveRow({ label, pending }: { label: string; pending: boolean }) {
  return (
    <div className="flex justify-end pt-2">
      <button type="submit" disabled={pending} className={primaryButtonClass}>{label}</button>
    </div>
  )
}

// Seed-once latch: the first render that has the loaded budget fills the
// fields; later refetches return a fresh object even when nothing changed,
// so re-seeding on identity would clobber typed edits. A section save
// already holds what it wrote, and cross-tab changes surface on the next
// mount. Loop-safe by construction: the guard is false after the first seed.
function useSeedOnce<T>(source: T | undefined, seed: (source: T) => void) {
  const [seeded, setSeeded] = useState(false)
  if (source !== undefined && !seeded) {
    setSeeded(true)
    seed(source)
  }
}

/** General: name, description, icon, color and the currency set. Saves only
 *  its own fields - the update endpoint applies just the keys a call sends,
 *  so the periods section's values are never touched by this save. */
function GeneralSection({ budget }: { budget: Budget }) {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('budgets')
  const queryClient = useQueryClient()
  // No autofocus on touch - don't yank the keyboard up over a fresh form.
  const isTouch = useIsTouch()
  const { canManageCurrencies } = usePermissions()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [icon, setIcon] = useState<string | null>(null)
  const [color, setColor] = useState<string | null>(null)
  // Order-significant (index 0 = shown first): the checklist shows the
  // checked rows in this order; "Make first" moves a code to the front.
  const [currencyCodes, setCurrencyCodes] = useState<string[]>([])
  // The add-in-place sheet behind the checklist's "Add another currency..."
  // affordance (owners and admins only).
  const [addCurrenciesOpen, setAddCurrenciesOpen] = useState(false)
  // The workspace's enabled rows, hidden flag included - the checklist
  // derives its rows from them. With at most one shown currency there is
  // nothing to choose, so the checklist field stays hidden and a save keeps
  // the budget's current set as-is.
  const { data: currencies = [] } = useEnabledCurrencies()
  const shownCurrencies = currencies.filter((c) => !c.is_hidden)
  useSeedOnce(budget, (b) => {
    setName(b.name)
    setDescription(b.description ?? '')
    setIcon(b.icon ?? null)
    setColor(b.color ?? null)
    setCurrencyCodes(b.currency_codes)
  })

  const mutation = useMutation({
    mutationFn: () => budgetsApi.update(budget.id, {
      name: name.trim(),
      // Empty clears the stored description: null is sent explicitly so the
      // key is never omitted (an omitted key would keep the old value).
      description: description.trim() || null,
      icon,
      color,
      currency_codes: currencyCodes,
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budgets']) })
      // The detail page switcher and this page read ['budget', id].
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget', budget.id]) })
      toast.success(t('settingsPage.saved'))
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('settingsPage.saveFailed'))),
  })

  const handleSubmit = () => {
    if (!name.trim()) return toast.error(t('settingsPage.nameRequired'))
    mutation.mutate()
  }

  return (
    <div>
      <h3 className="text-sm font-medium text-text mb-3">{t('settingsPage.generalSection')}</h3>
      <form onSubmit={(e) => { e.preventDefault(); handleSubmit() }} className="space-y-4">
        <div className="max-w-md">
          <label htmlFor="budget-settings-name" className={labelClass}>{t('settingsPage.nameLabel')}</label>
          <input id="budget-settings-name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} autoFocus={!isTouch} />
        </div>
        <div className="max-w-md">
          <label htmlFor="budget-settings-description" className={labelClass}>{t('settingsPage.descriptionLabel')}</label>
          <input
            id="budget-settings-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className={inputClass}
            placeholder={t('settingsPage.descriptionPlaceholder')}
          />
        </div>
        <IconColorPicker
          icon={icon}
          color={color}
          name={name}
          onChange={(next) => { setIcon(next.icon); setColor(next.color) }}
        />
        {shownCurrencies.length > 1 && (
          <BudgetCurrencyChecklist
            value={currencyCodes}
            onChange={setCurrencyCodes}
            currencies={currencies}
            onAdd={canManageCurrencies ? () => setAddCurrenciesOpen(true) : undefined}
          />
        )}
        <SectionSaveRow label={mutation.isPending ? t('settingsPage.saving') : t('settingsPage.save')} pending={mutation.isPending} />
      </form>
      {/* The checklist's add-in-place sheet. The picked code joins the
          budget's set (the enable already ran inside the sheet; the
          refetch brings the row's data for the checklist). */}
      {addCurrenciesOpen && (
        <AddCurrenciesSheet
          mode="single"
          onPicked={(code) => setCurrencyCodes((prev) => (prev.includes(code) ? prev : [...prev, code]))}
          onClose={() => setAddCurrenciesOpen(false)}
        />
      )}
    </div>
  )
}

/** Periods: the period type with its per-type fields. Changes apply forward
 *  only - existing periods keep their ranges, and the next derived period
 *  starts the day after the newest existing one ends (the note under the
 *  fields). Saves only the cadence keys, so General's values survive. */
function PeriodsSection({ budget }: { budget: Budget }) {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('budgets')
  const queryClient = useQueryClient()
  const [cadence, setCadence] = useState<Cadence>('monthly')
  const [monthStartDay, setMonthStartDay] = useState('1')
  const [weeks, setWeeks] = useState('2')
  const [anchor, setAnchor] = useState(() => todayIsoDate())
  useSeedOnce(budget, (b) => {
    setCadence(b.cadence)
    setMonthStartDay(String(b.month_start_day))
    // Weeks and anchor are stored for WEEKS budgets and null otherwise; the
    // defaults fill the fields so switching the type here shows a valid set.
    setWeeks(b.cadence_weeks != null ? String(b.cadence_weeks) : '2')
    setAnchor(b.cadence_anchor ?? todayIsoDate())
  })

  const { data: periods = [] } = useQuery({
    queryKey: wsKey(workspace?.id, ['periods', budget.id]),
    queryFn: () => budgetsApi.listPeriods(budget.id),
    // Cross-tab convergence - same rationale as the detail page.
    refetchOnWindowFocus: 'always',
  })

  const mutation = useMutation({
    mutationFn: () => {
      // Only the keys this section owns: the backend applies just the sent
      // keys, so the fields stay per-section. The server normalizes the
      // per-type fields of the other cadences to their defaults.
      const payload: BudgetInput = { cadence }
      if (cadence === 'weeks') {
        payload.cadence_weeks = parseInt(weeks, 10)
        payload.cadence_anchor = anchor
      }
      if (cadence === 'monthly') payload.month_start_day = parseInt(monthStartDay, 10)
      return budgetsApi.update(budget.id, payload)
    },
    onSuccess: () => {
      // The cards' context line and the detail page read these families.
      // Existing periods are untouched by the backend, so the periods list
      // stays as it is.
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budgets']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget', budget.id]) })
      toast.success(t('settingsPage.saved'))
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('settingsPage.saveFailed'))),
  })

  const handleSubmit = () => {
    if (cadence === 'monthly') {
      const day = parseInt(monthStartDay, 10)
      if (!Number.isInteger(day) || day < 1 || day > 28) {
        return toast.error(t('createForm.monthStartDayInvalid'))
      }
    }
    mutation.mutate()
  }

  // Newest period first (the list is newest-first): the next derived period
  // starts the day after it ends, so that date is where a change takes over.
  const newestPeriod = periods[0]
  const applyFromIso = newestPeriod ? nextDayIso(newestPeriod.end_date) : null
  const periodTypeLabel = t('settingsPage.periodTypeLabel')
  const periodTypeOptions = PERIOD_TYPE_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))

  return (
    <div>
      <h3 className="text-sm font-medium text-text mb-3">{t('settingsPage.periodsSection')}</h3>
      <form onSubmit={(e) => { e.preventDefault(); handleSubmit() }} className="space-y-4">
        <div className="max-w-md">
          <label htmlFor="budget-settings-period-type" className={labelClass}>{periodTypeLabel}</label>
          <Select
            id="budget-settings-period-type"
            value={cadence}
            onChange={(value) => setCadence(value)}
            options={periodTypeOptions}
            aria-label={periodTypeLabel}
            className="w-full"
          />
        </div>
        {cadence === 'monthly' && (
          <div className="max-w-md">
            <label htmlFor="budget-settings-month-start-day" className={labelClass}>{t('createForm.monthStartDayLabel')}</label>
            <input
              id="budget-settings-month-start-day"
              type="number"
              inputMode="numeric"
              min="1"
              max="28"
              value={monthStartDay}
              onChange={(e) => setMonthStartDay(e.target.value)}
              className={inputClass}
            />
            <p className="mt-1 text-[11px] text-text-muted">{t('createForm.monthStartDayHint')}</p>
          </div>
        )}
        {cadence === 'weeks' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-md">
            <div>
              <label htmlFor="budget-settings-weeks" className={labelClass}>{t('createForm.weeksLabel')}</label>
              <input
                id="budget-settings-weeks"
                type="number"
                inputMode="numeric"
                min="1"
                value={weeks}
                onChange={(e) => setWeeks(e.target.value)}
                className={inputClass}
              />
            </div>
            <div>
              <label className={labelClass}>{t('createForm.anchorLabel')}</label>
              <DatePicker value={anchor} onChange={setAnchor} />
            </div>
          </div>
        )}
        {applyFromIso && (
          <p className="text-xs text-text-muted">{t('settingsPage.applyFrom', { date: formatFullDate(applyFromIso) })}</p>
        )}
        <SectionSaveRow label={mutation.isPending ? t('settingsPage.saving') : t('settingsPage.save')} pending={mutation.isPending} />
      </form>
    </div>
  )
}

/** Main budget: one switch, saved on toggle. It points the workspace's
 *  default at this budget (what the transaction form preselects). On the
 *  main budget itself the switch is on and locked - turning the main OFF
 *  has no representation; the main changes by making another budget main. */
function MainBudgetSection({ budget }: { budget: Budget }) {
  const { t } = useTranslation('budgets')
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  const { data: budgets = [] } = useBudgets(false)

  // Same derivation as the cards' Main chip: the saved default, or - until
  // an admin visit saves one - the first active budget.
  const effectiveMainId = workspace?.default_budget_id ?? budgets.find((b) => b.is_active)?.id ?? null
  const isMainBudget = effectiveMainId === budget.id

  const makeMainMutation = useMutation({
    mutationFn: () => {
      if (workspace == null) return Promise.reject(new Error('No workspace'))
      return workspacesApi.setDefaultBudget(workspace.id, budget.id)
    },
    onSuccess: () => {
      // The workspace refetch repaints every reader of default_budget_id -
      // the chip moving on the cards IS the feedback, so no success toast.
      queryClient.invalidateQueries({ queryKey: ['workspace-current'] })
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('makeMainFailed'))),
  })

  return (
    <div>
      <h3 className="text-sm font-medium text-text mb-3">{t('settingsPage.mainSection')}</h3>
      <div className="flex items-center gap-3">
        <Switch
          checked={isMainBudget}
          disabled={isMainBudget || makeMainMutation.isPending}
          onChange={() => makeMainMutation.mutate()}
          aria-label={t('settingsPage.mainSwitchAria')}
        />
        <p className="text-sm text-text-muted min-w-0 break-words">{t('settingsPage.mainHint')}</p>
      </div>
      {isMainBudget && (
        <p className="mt-2 text-xs text-text-muted">{t('settingsPage.mainDisabledReason')}</p>
      )}
    </div>
  )
}

/** Mount-per-use: the delete confirmation seeds its name input in a useState
 *  initializer, so the caller renders it ONLY while open (unmount on close).
 *  A fresh mount per open starts every session with an empty input. */
function DeleteBudgetModal({ budget, onClose, onDeleted }: { budget: Budget; onClose: () => void; onDeleted: () => void }) {
  const { t } = useTranslation('budgets')
  const { workspace } = useWorkspace()
  const queryClient = useQueryClient()

  const { data: usage }: { data: BudgetUsage | undefined } = useQuery({
    // Nested under the ['budget', id] family so budget invalidations refresh
    // it with no extra wiring.
    queryKey: wsKey(workspace?.id, ['budget', budget.id, 'usage']),
    queryFn: () => budgetsApi.usage(budget.id),
  })

  const [nameInput, setNameInput] = useState('')

  // Transactions and items pointing at the budget's categories keep their
  // amounts but lose the category - the one effect a typed name guards
  // against. The other counts only remove the budget's own rows, so a plain
  // confirm is enough there.
  const losesCategories = usage != null && (usage.transactions > 0 || usage.items > 0)
  const canConfirm = usage != null && !(losesCategories && nameInput !== budget.name)

  // Non-zero counts only: the summary names what THIS delete changes, in the
  // "Label: {{count}}" register of the import summary.
  const countLines: string[] = usage == null ? [] : (
    [
      { text: t('settingsPage.countCategories', { count: usage.categories }), value: usage.categories },
      { text: t('settingsPage.countPeriods', { count: usage.periods }), value: usage.periods },
      { text: t('settingsPage.countPlannedAmounts', { count: usage.planned_amounts }), value: usage.planned_amounts },
      { text: t('settingsPage.countTransactions', { count: usage.transactions }), value: usage.transactions },
      { text: t('settingsPage.countItems', { count: usage.items }), value: usage.items },
      { text: t('settingsPage.countPlannedItems', { count: usage.planned_items }), value: usage.planned_items },
      { text: t('settingsPage.countRecurringRules', { count: usage.recurring_rules }), value: usage.recurring_rules },
      { text: t('settingsPage.countBookmarks', { count: usage.bookmarks }), value: usage.bookmarks },
    ]
  ).filter((line) => line.value > 0).map((line) => line.text)

  const deleteMutation = useMutation({
    mutationFn: () => budgetsApi.delete(budget.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budgets']) })
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['workspace-categories']) })
      // The workspace's default_budget may point at the deleted budget; the
      // backend clears it, and the refetch repaints the main-budget chip.
      queryClient.invalidateQueries({ queryKey: ['workspace-current'] })
      toast.success(t('deleted'))
      onDeleted()
    },
    // A destructive confirm with a name to correct stays open on error - the
    // server message lands as a toast and the typed name survives.
    onError: (error) => toast.error(getApiErrorMessage(error, t('deleteFailed'))),
  })

  return (
    <Modal
      open
      onClose={onClose}
      title={t('settingsPage.deleteTitle')}
      className="p-6"
      footer={
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} disabled={deleteMutation.isPending} className={secondaryButtonClass}>
            {t('settingsPage.cancel')}
          </button>
          <button
            type="button"
            disabled={!canConfirm || deleteMutation.isPending}
            onClick={() => deleteMutation.mutate()}
            className={solidNegativeButtonClass}
          >
            {deleteMutation.isPending ? t('settingsPage.deleting') : t('settingsPage.deleteConfirm')}
          </button>
        </div>
      }
    >
      {usage == null ? (
        <p className="text-sm text-text-muted">{t('settingsPage.deleteCounting')}</p>
      ) : countLines.length > 0 && (
        <ul className="text-sm text-text space-y-1">
          {countLines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {losesCategories && (
        <div className="mt-3">
          <label htmlFor="budget-delete-name" className={labelClass}>{t('settingsPage.deleteNamePrompt', { name: budget.name })}</label>
          <input
            id="budget-delete-name"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            className={inputClass}
            placeholder={t('settingsPage.deleteNamePlaceholder')}
            autoComplete="off"
          />
        </div>
      )}
    </Modal>
  )
}

/** Danger zone: archive (reversible, with the cards' Undo toast) and delete
 *  (the counted, name-gated confirmation). is_active lives on the budget
 *  object, so the section flips between archive and unarchive as soon as the
 *  ['budget', id] invalidation refetch lands. */
function DangerZoneSection({ budget, onDeleted }: { budget: Budget; onDeleted: () => void }) {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('budgets')
  const queryClient = useQueryClient()
  const [deleteOpen, setDeleteOpen] = useState(false)

  const invalidateAfterArchive = () => {
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budgets']) })
    queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budget', budget.id]) })
  }

  // Archive is reversible while its toast is up, so no confirm - the Undo
  // button calls the unarchive mutation and dismisses the toast (the same
  // shape as the cards' archive action).
  const archiveMutation = useMutation({
    mutationFn: () => budgetsApi.setArchive(budget.id, false),
    onSuccess: () => {
      invalidateAfterArchive()
      // Archiving the main budget clears the workspace's default_budget
      // server-side, so the workspace query refetches and every "main"
      // surface (the detail page's main-only lines, the list's
      // first-active auto-save) drops the stale pointer. This sits on the
      // archive path, not the shared helper above: unarchive never
      // restores the pointer, so it must not refetch the workspace.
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
      invalidateAfterArchive()
      toast.success(t('unarchived'))
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('unarchiveFailed'))),
  })

  return (
    <div>
      <h3 className="text-sm font-medium text-text mb-3">{t('settingsPage.dangerSection')}</h3>
      <div className="space-y-4">
        <div className="bg-warning-bg rounded-sm border border-border p-6 max-sm:p-4">
          <p className="text-sm font-medium text-text">{t('settingsPage.archiveTitle')}</p>
          <p className="text-sm text-text-muted mt-1 mb-3">{t('settingsPage.archiveDesc')}</p>
          {budget.is_active ? (
            <button
              type="button"
              onClick={() => archiveMutation.mutate()}
              disabled={archiveMutation.isPending}
              className={destructiveButtonClass}
            >
              {t('settingsPage.archive')}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => unarchiveMutation.mutate()}
              disabled={unarchiveMutation.isPending}
              className={secondaryButtonClass}
            >
              {t('settingsPage.unarchive')}
            </button>
          )}
        </div>
        <div className="bg-negative-bg rounded-sm border border-border p-6 max-sm:p-4">
          <p className="text-sm font-medium text-text">{t('settingsPage.deleteTitle')}</p>
          <p className="text-sm text-text mt-1 mb-3">{t('settingsPage.deleteDesc')}</p>
          <button type="button" onClick={() => setDeleteOpen(true)} className={destructiveButtonClass}>
            {t('settingsPage.delete')}
          </button>
        </div>
      </div>
      {deleteOpen && (
        <DeleteBudgetModal
          budget={budget}
          onClose={() => setDeleteOpen(false)}
          onDeleted={onDeleted}
        />
      )}
    </div>
  )
}

/** The budget settings page (route /budgets/:id/settings): general, periods,
 *  main-budget and danger-zone sections, each saving its own fields. Only
 *  admins can change a budget (the backend gates the endpoint on admin
 *  roles), so the page redirects everyone else to the list. */
export default function BudgetSettingsPage() {
  const { t } = useTranslation('budgets')
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const budgetId = Number(id)
  const { workspace, isLoading: workspaceLoading } = useWorkspace()
  const { canManageAccounts } = usePermissions()

  const { data: budget, isError: budgetError } = useQuery({
    queryKey: wsKey(workspace?.id, ['budget', budgetId]),
    queryFn: () => budgetsApi.get(budgetId),
  })

  // Held through the workspace-loading window so a legitimate admin is not
  // bounced by an unresolved role (the record pages' gate shape).
  if (!workspaceLoading && (!workspace || !canManageAccounts)) {
    return <Navigate to="/budgets" replace />
  }

  if (!budget) {
    return (
      <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
        <PageHeader
          breadcrumb={t('budgetFallback')}
          backTo="/budgets"
          title={t('settingsPage.title')}
          showAccountActions
        />
        {budgetError ? (
          <p className="text-sm text-text-muted">{t('settingsPage.loadFailed')}</p>
        ) : (
          <div className="space-y-6">
            <div className="h-4 w-48 bg-surface-muted rounded-sm animate-pulse" />
            <div className="h-24 bg-surface-muted rounded-sm animate-pulse" />
            <div className="h-24 bg-surface-muted rounded-sm animate-pulse" />
            <div className="h-16 bg-surface-muted rounded-sm animate-pulse" />
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
      <PageHeader
        breadcrumb={budget.name}
        backTo={`/budgets/${budgetId}`}
        title={t('settingsPage.title')}
        showAccountActions
      />
      <div className="space-y-10 mt-2">
        <GeneralSection budget={budget} />
        <PeriodsSection budget={budget} />
        <MainBudgetSection budget={budget} />
        <DangerZoneSection budget={budget} onDeleted={() => navigate('/budgets')} />
      </div>
    </div>
  )
}
