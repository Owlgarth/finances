import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import FormPage from '../components/layout/FormPage'
import IconColorPicker from '../components/common/IconColorPicker'
import BudgetCurrencyChecklist from '../components/currencies/BudgetCurrencyChecklist'
import AddCurrenciesSheet from '../components/currencies/AddCurrenciesSheet'
import Select from '../components/common/Select'
import DatePicker from '../components/DatePicker'
import { budgetsApi } from '../api/client'
import { wsKey } from '../api/queryKeys'
import type { BudgetCreateInput } from '../api/client'
import type { Budget, Cadence } from '../types'
import { useBudgets, useEnabledCurrencies } from '../hooks/useDomain'
import { useIsTouch } from '../hooks/useBreakpoint'
import { usePermissions } from '../hooks/usePermissions'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { getApiErrorMessage } from '../utils/errors'
import { formatPeriodName } from '../utils/format'
import { todayIsoDate, toIsoDate } from '../utils/dates'
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../components/common/formStyles'

// Keys only: t() resolves at render time inside the component (a module-level
// t() would freeze the language at load time). The starter set is a fixed
// catalog list - the names arrive translated in the active language and go
// to the wire as category_names verbatim.
const STARTER_CATEGORY_KEYS = [
  'starterCategories.groceries',
  'starterCategories.transport',
  'starterCategories.housing',
  'starterCategories.entertainment',
  'starterCategories.health',
  'starterCategories.other',
] as const

// The "how do you want to plan?" choices. Keys only, same register as the
// starter list above; the descriptions live in the catalog beside them.
const PLAN_CHOICES = [
  { value: 'monthly', titleKey: 'createForm.planMonthlyTitle', descKey: 'createForm.planMonthlyDesc' },
  { value: 'weeks', titleKey: 'createForm.planWeeksTitle', descKey: 'createForm.planWeeksDesc' },
  { value: 'custom', titleKey: 'createForm.planCustomTitle', descKey: 'createForm.planCustomDesc' },
] as const

// The starting-point choices. The copy row renders only when the workspace
// has active budgets to copy from.
const START_POINT_CHOICES = [
  { value: 'empty', titleKey: 'createForm.startEmpty', descKey: 'createForm.startEmptyDesc' },
  { value: 'starter', titleKey: 'createForm.startStarter', descKey: 'createForm.startStarterDesc' },
  { value: 'copy', titleKey: 'createForm.startCopy', descKey: 'createForm.startCopyDesc' },
] as const

type StartPoint = (typeof START_POINT_CHOICES)[number]['value']

// Default custom-period window: today through today + 29 days (a 30-day
// window), pre-named with formatPeriodName exactly as date changes re-name
// it. Both dates are local calendar dates, the same "today" the anchor-date
// initializer uses.
function initialCustomPeriod(): { start: string; end: string; name: string } {
  const start = todayIsoDate()
  const end = new Date()
  end.setDate(end.getDate() + 29)
  const endIso = toIsoDate(end)
  return { start, end: endIso, name: formatPeriodName(start, endIso) }
}

// One row of a single-choice group (the plan and starting-point sections):
// a real button carrying radio semantics, the selected row on the primary
// border. Padded rows are their own hit areas - never the shared hit-area
// utility, whose expansion would overlap the adjacent rows.
function choiceRowClass(selected: boolean): string {
  const base =
    'flex flex-col justify-start w-full text-left border rounded-sm px-3 py-2.5 transition-colors ' +
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'
  return `${base} ${selected ? 'border-primary bg-surface-hover' : 'border-border hover:bg-surface-hover'}`
}

export default function NewBudgetPage() {
  const { t } = useTranslation('budgets')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  // No autofocus on touch - don't yank the keyboard up over a fresh form.
  const isTouch = useIsTouch()
  const { workspace, isLoading: workspaceLoading } = useWorkspace()
  const { canManageAccounts, canManageCurrencies } = usePermissions()

  const [name, setName] = useState('')
  const [icon, setIcon] = useState<string | null>(null)
  const [color, setColor] = useState<string | null>(null)
  const [cadence, setCadence] = useState<Cadence>('monthly')
  const [monthStartDay, setMonthStartDay] = useState('1')
  const [weeks, setWeeks] = useState('2')
  const [anchor, setAnchor] = useState(() => todayIsoDate())
  const [customStart, setCustomStart] = useState(() => initialCustomPeriod().start)
  const [customEnd, setCustomEnd] = useState(() => initialCustomPeriod().end)
  const [customName, setCustomName] = useState(() => initialCustomPeriod().name)
  // Once the user edits the period name, date changes stop re-deriving it.
  const [nameTouched, setNameTouched] = useState(false)
  // Currencies the budget plans for, order-significant (index 0 = shown
  // first). Derived-until-touched: until the user edits the set, an empty
  // selection shows and submits [primary] - the first entry of the enabled
  // list, which the backend orders with the workspace's primary currency
  // first. A light default; users add more currencies deliberately.
  const { data: currencies = [] } = useEnabledCurrencies()
  const [currencyCodes, setCurrencyCodes] = useState<string[]>([])
  const [currencyTouched, setCurrencyTouched] = useState(false)
  // The add-in-place sheet for the checklist's "Add another currency..."
  // affordance (owners and admins only).
  const [addCurrenciesOpen, setAddCurrenciesOpen] = useState(false)
  const effectiveCurrencyCodes =
    currencyTouched || currencies.length === 0 ? currencyCodes : [currencies[0].code]
  // Hidden currencies are not offered for a new budget. With at most one
  // shown currency there is nothing to choose, so the whole checklist field
  // stays hidden and the derived default (the workspace's main currency)
  // is what the create sends.
  const shownCurrencies = currencies.filter((c) => !c.is_hidden)
  // Starting point: empty, the starter categories, or a copy of another
  // budget's categories and current plan.
  const [startPoint, setStartPoint] = useState<StartPoint>('empty')
  const [copyFromId, setCopyFromId] = useState<number | null>(null)
  const { data: budgets = [] } = useBudgets(false)
  const copySources: Budget[] = budgets.filter((b) => b.is_active)

  const starterNames = STARTER_CATEGORY_KEYS.map((key) => t(key))

  // Custom cadence: create the budget, then chain its first period - custom
  // ranges are never derived server-side (PeriodService.compute_range raises
  // NoPeriodForDateError for CUSTOM), so without this the new budget has no
  // periods until one is added from the budget page.
  const mutation = useMutation({
    mutationFn: async () => {
      const payload: BudgetCreateInput = {
        name: name.trim(),
        cadence,
        icon,
        color,
        cadence_weeks: cadence === 'weeks' ? parseInt(weeks, 10) : null,
        cadence_anchor: cadence === 'weeks' ? anchor : null,
        month_start_day: cadence === 'monthly' ? parseInt(monthStartDay, 10) : null,
        currency_codes: effectiveCurrencyCodes,
      }
      if (startPoint === 'starter') payload.category_names = starterNames
      if (startPoint === 'copy' && copyFromId != null) payload.copy_from_budget_id = copyFromId
      const budget = await budgetsApi.create(payload)
      if (cadence === 'custom') {
        try {
          await budgetsApi.createPeriod(budget.id, {
            name: customName.trim(),
            start_date: customStart,
            end_date: customEnd,
          })
        } catch (error) {
          // The budget exists; only the first period failed. Point the user
          // at the recovery path but treat the overall create as successful.
          toast.error(t('createForm.firstPeriodFailed', {
            message: getApiErrorMessage(error, t('createForm.firstPeriodFailedFallback')),
          }))
        }
      }
      return budget
    },
    onSuccess: (budget) => {
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['budgets']) })
      toast.success(t('createForm.created'))
      // Open the new budget with its categories ready for a plan - the
      // invalidation rides the query cache, so the detail page mounts on
      // fresh data.
      navigate(`/budgets/${budget.id}`)
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('createForm.createFailed'))),
  })

  // Only admins can create budgets (the backend gates the endpoint on admin
  // roles); viewers and members never see this form. Held through the
  // workspace-loading window so a legitimate admin is not bounced by an
  // unresolved role. Below every hook: React forbids conditional hook calls.
  if (!workspaceLoading && (!workspace || !canManageAccounts)) {
    return <Navigate to="/budgets" replace />
  }

  // Back navigation. React Router's history state carries the stack index
  // (idx); idx > 0 means an in-app entry exists to go back to. A direct load
  // or refresh of /budgets/new sits at idx 0 - falling back to the list
  // keeps Back-like closes working from a deep link.
  const navigateBack = () => {
    if (window.history.state?.idx > 0) navigate(-1)
    else navigate('/budgets', { replace: true })
  }

  const handleSubmit = () => {
    if (!name.trim()) return toast.error(t('createForm.nameRequired'))
    if (cadence === 'monthly') {
      const day = parseInt(monthStartDay, 10)
      if (!Number.isInteger(day) || day < 1 || day > 28) {
        return toast.error(t('createForm.monthStartDayInvalid'))
      }
    }
    if (cadence === 'custom') {
      if (!customName.trim()) return toast.error(t('createForm.periodNameRequired'))
      // yyyy-MM-dd strings compare correctly lexicographically.
      if (customEnd < customStart) return toast.error(t('createForm.endAfterStart'))
    }
    if (startPoint === 'copy' && copyFromId == null) {
      return toast.error(t('createForm.copySourceRequired'))
    }
    mutation.mutate()
  }

  // Lifted for reuse across the submit row and the section labels.
  const createLabel = mutation.isPending ? t('createForm.creating') : t('createForm.create')
  const cancelLabel = t('createForm.cancel')
  const planLabel = t('createForm.planLabel')
  const startPointLabel = t('createForm.startPointLabel')

  return (
    <>
      <div className="p-6 max-sm:p-0 max-w-5xl mx-auto">
        <FormPage
          title={t('newBudget')}
          onClose={navigateBack}
          footer={
            // Phones: the primary alone, full width - the back arrow is the
            // leave path. From 640 px: Cancel, then the primary.
            <div className="flex justify-end gap-2">
              <button type="button" onClick={navigateBack} disabled={mutation.isPending} className={`${secondaryButtonClass} max-sm:hidden`}>
                {cancelLabel}
              </button>
              <button type="button" onClick={handleSubmit} disabled={mutation.isPending} className={`${primaryButtonClass} max-sm:w-full`}>
                {createLabel}
              </button>
            </div>
          }
        >
          <form
            onSubmit={(e) => { e.preventDefault(); handleSubmit() }}
            className="space-y-5 pb-4"
          >
            <div>
              <label htmlFor="budget-name" className={labelClass}>{t('createForm.nameLabel')}</label>
              <input id="budget-name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} autoFocus={!isTouch} />
            </div>
            <IconColorPicker
              icon={icon}
              color={color}
              name={name}
              onChange={(next) => { setIcon(next.icon); setColor(next.color) }}
            />
            <div>
              <label className={labelClass}>{planLabel}</label>
              <div role="radiogroup" aria-label={planLabel} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {PLAN_CHOICES.map((choice) => (
                  <button
                    key={choice.value}
                    type="button"
                    role="radio"
                    aria-checked={cadence === choice.value}
                    onClick={() => setCadence(choice.value)}
                    className={choiceRowClass(cadence === choice.value)}
                  >
                    <span className="block text-sm font-medium text-text">{t(choice.titleKey)}</span>
                    <span className="block mt-0.5 text-xs text-text-muted">{t(choice.descKey)}</span>
                  </button>
                ))}
              </div>
              {cadence === 'monthly' && (
                <div className="mt-3 max-w-xs">
                  <label htmlFor="budget-month-start-day" className={labelClass}>{t('createForm.monthStartDayLabel')}</label>
                  <input
                    id="budget-month-start-day"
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
                <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="budget-weeks" className={labelClass}>{t('createForm.weeksLabel')}</label>
                    <input id="budget-weeks" type="number" inputMode="numeric" min="1" value={weeks} onChange={(e) => setWeeks(e.target.value)} className={inputClass} />
                  </div>
                  <div>
                    <label className={labelClass}>{t('createForm.anchorLabel')}</label>
                    <DatePicker value={anchor} onChange={setAnchor} />
                  </div>
                </div>
              )}
              {cadence === 'custom' && (
                <div className="mt-3 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="budget-period-start" className={labelClass}>{t('createForm.startLabel')}</label>
                      <DatePicker
                        id="budget-period-start"
                        placeholder={t('createForm.startPlaceholder')}
                        value={customStart}
                        onChange={(v) => {
                          setCustomStart(v)
                          if (!nameTouched) setCustomName(formatPeriodName(v, customEnd))
                        }}
                      />
                    </div>
                    <div>
                      <label htmlFor="budget-period-end" className={labelClass}>{t('createForm.endLabel')}</label>
                      <DatePicker
                        id="budget-period-end"
                        placeholder={t('createForm.endPlaceholder')}
                        value={customEnd}
                        onChange={(v) => {
                          setCustomEnd(v)
                          if (!nameTouched) setCustomName(formatPeriodName(customStart, v))
                        }}
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="budget-period-name" className={labelClass}>{t('createForm.periodNameLabel')}</label>
                    <input
                      id="budget-period-name"
                      value={customName}
                      onChange={(e) => { setNameTouched(true); setCustomName(e.target.value) }}
                      className={inputClass}
                    />
                  </div>
                </div>
              )}
            </div>
            {shownCurrencies.length > 1 && (
              <BudgetCurrencyChecklist
                value={effectiveCurrencyCodes}
                onChange={(next) => { setCurrencyTouched(true); setCurrencyCodes(next) }}
                currencies={currencies}
                onAdd={canManageCurrencies ? () => setAddCurrenciesOpen(true) : undefined}
              />
            )}
            <div>
              <label className={labelClass}>{startPointLabel}</label>
              <div role="radiogroup" aria-label={startPointLabel} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {START_POINT_CHOICES.map((choice) => {
                  // The copy row needs a source to exist; with no other
                  // active budgets it is not offered at all.
                  if (choice.value === 'copy' && copySources.length === 0) return null
                  const selected = startPoint === choice.value
                  return (
                    <button
                      key={choice.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setStartPoint(choice.value)}
                      className={choiceRowClass(selected)}
                    >
                      <span className="block text-sm font-medium text-text">{t(choice.titleKey)}</span>
                      <span className="block mt-0.5 text-xs text-text-muted">{t(choice.descKey)}</span>
                    </button>
                  )
                })}
              </div>
              {startPoint === 'starter' && (
                <p className="mt-1 text-[11px] text-text-muted">{starterNames.join(', ')}</p>
              )}
              {startPoint === 'copy' && (
                <div className="mt-2 max-w-xs">
                  <label htmlFor="budget-copy-source" className={labelClass}>{t('createForm.copySourceLabel')}</label>
                  <Select
                    id="budget-copy-source"
                    value={copyFromId}
                    onChange={setCopyFromId}
                    options={copySources.map((b) => ({ value: b.id, label: b.name }))}
                    placeholder={t('createForm.copySourcePlaceholder')}
                    aria-label={t('createForm.copySourceLabel')}
                    className="w-full"
                  />
                </div>
              )}
            </div>
          </form>
        </FormPage>
      </div>
      {/* The checklist's add-in-place sheet. The picked code joins the
          budget's set (the enable already ran inside the sheet; the
          refetch brings the row's data for the checklist). */}
      {addCurrenciesOpen && (
        <AddCurrenciesSheet
          mode="single"
          onPicked={(code) => {
            setCurrencyTouched(true)
            setCurrencyCodes((prev) => (prev.includes(code) ? prev : [...effectiveCurrencyCodes, code]))
          }}
          onClose={() => setAddCurrenciesOpen(false)}
        />
      )}
    </>
  )
}
