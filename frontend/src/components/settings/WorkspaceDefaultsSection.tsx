import { useRef } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import MultiSelect from '../common/MultiSelect'
import type { SelectOption } from '../common/Select'
import { labelClass } from '../common/formStyles'
import { useUpdateWorkspaceSettings, useWorkspaceSettings, workspaceSettingsKey } from '../../hooks/useWorkspaceSettings'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import {
  normalizePlannedPage,
  normalizeTransactionsPage,
  normalizeTransfersPage,
  PAGE_BUILTIN_DEFAULTS,
} from '../../utils/pageDefaults'
import type { WorkspaceSettingsPatch } from '../../api/client'
import type {
  PlannedOrderingValue,
  PlannedStatusValue,
  PlannedViewValue,
  RangePreset,
  TransactionType,
  TransactionsOrderingValue,
  UserWorkspaceSettings,
} from '../../types'
import PreferenceRow, { choiceEditor } from '../profile/PreferenceRow'
import { FieldEditorShell } from '../transactions/recordParts'

// Sentinel for "no preference - the page uses its built-in default" in the
// single-selects. Select cannot hold null (a null value renders the muted
// placeholder, which is not a selectable option), so "Default" is a real
// FIRST option carrying this value. Entity-enum strings never contain the
// sentinel string, so it cannot collide (the numeric NO_ACCOUNT = 0 recipe
// adapted for string enums).
const NO_DEFAULT = '__default'

// Option arrays carry keys only: values are the wire enums and never
// translate; labels resolve through t() inside the component - the pages'
// own convention. These are local twins of the page arrays (Planned's
// STATUS_OPTIONS / SORT_OPTIONS / view tabs and Transactions' TYPE_OPTIONS /
// SORT_OPTIONS are module-level and not exported): same values, same
// labelKeys in the same namespaces, so this section's labels cannot drift
// from the pages'. If the pages ever export their arrays, import them
// instead of maintaining these twins.
const PLANNED_STATUS_KEYS = [
  { value: 'all', labelKey: 'status.all' },
  { value: 'pending', labelKey: 'status.pending' },
  { value: 'done', labelKey: 'status.done' },
  { value: 'cancelled', labelKey: 'status.cancelled' },
] as const

const PLANNED_VIEW_KEYS = [
  { value: 'planned', labelKey: 'recurring.tabPlanned' },
  { value: 'recurring', labelKey: 'recurring.tabRecurring' },
] as const

const PLANNED_ORDERING_KEYS = [
  { value: 'planned_date', labelKey: 'sort.soonest' },
  { value: '-planned_date', labelKey: 'sort.latest' },
  { value: '-amount', labelKey: 'sort.amountDesc' },
  { value: 'amount', labelKey: 'sort.amountAsc' },
  { value: 'name', labelKey: 'sort.name' },
] as const

const TX_TYPE_KEYS = [
  { value: 'income', labelKey: 'type.income' },
  { value: 'expense', labelKey: 'type.expense' },
  { value: 'adjustment', labelKey: 'type.adjustment' },
] as const

const TX_ORDERING_KEYS = [
  { value: '-date', labelKey: 'sort.newest' },
  { value: 'date', labelKey: 'sort.oldest' },
  { value: '-amount', labelKey: 'sort.amountDesc' },
  { value: 'amount', labelKey: 'sort.amountAsc' },
  { value: 'description', labelKey: 'sort.description' },
] as const

// The range facet has no page label source to mirror: no page offers a
// month/week/year/all picker (the list-filter chips are this-month /
// last-month / last-30 / this-year / all-time). These settings-namespace
// keys are the single label source for all three pages' range selects.
const RANGE_KEYS = [
  { value: 'month', labelKey: 'workspaceSettings.defaults.rangeMonth' },
  { value: 'week', labelKey: 'workspaceSettings.defaults.rangeWeek' },
  { value: 'year', labelKey: 'workspaceSettings.defaults.rangeYear' },
  { value: 'all', labelKey: 'workspaceSettings.defaults.rangeAll' },
] as const

// The saved side of every row value: the stored blob through the same
// normalize functions the pages apply. Undefined data (query cold or
// errored) normalizes to all-null - the rows stay disabled until real data
// has arrived, so the nulls never reach a save.
function settingsToPatch(settings: UserWorkspaceSettings | undefined): WorkspaceSettingsPatch {
  return {
    planned: normalizePlannedPage(settings?.planned),
    transactions: normalizeTransactionsPage(settings?.transactions),
    transfers: normalizeTransfersPage(settings?.transfers),
  }
}

// Label key of one option value, looked up in the same key array that
// feeds the select - the "Default (...)" sentinel interpolates the
// built-in's translated name from HERE, never a re-typed copy (a second
// translation of the same name would drift under translation). The caller
// resolves the key through its own namespaced t(): the as-const labelKeys
// flow into t() as literal unions, the pages' own option-lookup shape.
// Keep in sync with labelKeyFor in components/profile/PreferencesForm.tsx
// (byte-equivalent copy; the third consumer is the extraction trigger).
function labelKeyFor<T extends string, K extends string>(
  keys: ReadonlyArray<{ readonly value: T; readonly labelKey: K }>,
  value: T,
): K {
  // Non-null: the built-ins and these arrays mirror the same wire enums -
  // the same sync assumption the pages' own option lookups make.
  return keys.find((o) => o.value === value)!.labelKey
}

// Label node of one value from an options array (the sentinel included).
function optionLabel<T extends string | number>(options: SelectOption<T>[], value: T): ReactNode {
  return options.find((o) => o.value === value)?.label
}

// "Nothing changed" for the type facet. The committed value is a fresh array
// on every render (normalizeTransactionsPage rebuilds it in the wire enum's
// order) and the draft keeps the toggle order, so reference identity cannot
// answer it: two selections are the same setting when they hold the same
// members. Both sides hold unique values (the multi-select toggles membership;
// the normalize keeps one entry per wire value).
function sameTypes(next: TransactionType[], value: TransactionType[]): boolean {
  return next.length === value.length && next.every((type) => value.includes(type))
}

/** The Lists section body: the personal per-workspace page defaults, one
 *  autosaving row per facet. Each save PATCHes the full blob shape (all
 *  three page sub-objects) with only its own facet replaced; the other
 *  facets compose from the cache entry read at save time, and saves run
 *  one at a time, so two rows never overwrite each other's change.
 *  Renders for every role - these defaults are personal, not
 *  administrative, so there is no permission gate and no note. */
export default function WorkspaceDefaultsSection() {
  const { t } = useTranslation('settings')
  const { t: tPlanned } = useTranslation('planned')
  const { t: tTx } = useTranslation('transactions')
  const { t: tCommon } = useTranslation('common')
  const { workspace } = useWorkspace()
  const { data } = useWorkspaceSettings()
  const updateSettings = useUpdateWorkspaceSettings()
  const queryClient = useQueryClient()

  // A row resolves only after the ['workspace-settings'] refetch has run to
  // completion: the hook's onSuccess returns the invalidation promise, so
  // awaiting mutateAsync covers PATCH + (single) refetch and this function
  // adds no invalidation of its own. Saves also run one at a time - a row's
  // blob is composed only after the previous save's refetch has landed, so
  // its PATCH echoes that save instead of reverting it. The chain matters
  // for an editor that was already open when another row's save started
  // (rows are disabled while a save is pending, but an open editor still
  // commits through here).
  const saveChain = useRef<Promise<void>>(Promise.resolve())
  const saveSettings = (compose: (latest: WorkspaceSettingsPatch) => WorkspaceSettingsPatch) => {
    const run = saveChain.current.then(async () => {
      // The blob is composed from the cache entry at request time, never
      // the render closure: two saves landing in one render gap must not
      // echo each other's stale facets.
      const stored = queryClient.getQueryData<UserWorkspaceSettings>(workspaceSettingsKey(workspace?.id))
      if (stored == null) {
        // The cache entry is gone (a workspace switch purged it): refuse
        // the write rather than PATCH normalized nulls over facets that
        // were never loaded. EditableField renders a plain Error's own
        // message under the row, so throw it already translated.
        throw new Error(tCommon('editableField.updateFailed'))
      }
      return updateSettings.mutateAsync(compose(settingsToPatch(stored)))
    })
    saveChain.current = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  // The "Default (...)" option label: one key per label shape, the built-in
  // name interpolated from the same translated source the pages use.
  const defaultOptionLabel = (builtIn: string) => t('workspaceSettings.defaults.defaultOption', { builtIn })

  // Option arrays: sentinel first, then the real values with labels from
  // the same labelKeys the pages use (planned / transactions namespaces);
  // range labels from the settings namespace (no page source exists).
  const plannedStatusOptions: SelectOption<PlannedStatusValue | typeof NO_DEFAULT>[] = [
    { value: NO_DEFAULT, label: defaultOptionLabel(tPlanned(labelKeyFor(PLANNED_STATUS_KEYS, PAGE_BUILTIN_DEFAULTS.planned.status))) },
    ...PLANNED_STATUS_KEYS.map((o) => ({ value: o.value, label: tPlanned(o.labelKey) })),
  ]
  const plannedRangeOptions: SelectOption<RangePreset | typeof NO_DEFAULT>[] = [
    { value: NO_DEFAULT, label: defaultOptionLabel(t(labelKeyFor(RANGE_KEYS, PAGE_BUILTIN_DEFAULTS.planned.range))) },
    ...RANGE_KEYS.map((o) => ({ value: o.value, label: t(o.labelKey) })),
  ]
  const plannedViewOptions: SelectOption<PlannedViewValue | typeof NO_DEFAULT>[] = [
    { value: NO_DEFAULT, label: defaultOptionLabel(tPlanned(labelKeyFor(PLANNED_VIEW_KEYS, PAGE_BUILTIN_DEFAULTS.planned.view))) },
    ...PLANNED_VIEW_KEYS.map((o) => ({ value: o.value, label: tPlanned(o.labelKey) })),
  ]
  const plannedOrderingOptions: SelectOption<PlannedOrderingValue | typeof NO_DEFAULT>[] = [
    { value: NO_DEFAULT, label: defaultOptionLabel(tPlanned(labelKeyFor(PLANNED_ORDERING_KEYS, PAGE_BUILTIN_DEFAULTS.planned.ordering))) },
    ...PLANNED_ORDERING_KEYS.map((o) => ({ value: o.value, label: tPlanned(o.labelKey) })),
  ]
  const txRangeOptions: SelectOption<RangePreset | typeof NO_DEFAULT>[] = [
    { value: NO_DEFAULT, label: defaultOptionLabel(t(labelKeyFor(RANGE_KEYS, PAGE_BUILTIN_DEFAULTS.transactions.range))) },
    ...RANGE_KEYS.map((o) => ({ value: o.value, label: t(o.labelKey) })),
  ]
  // No sentinel option here: the empty selection IS "no preference".
  const txTypeOptions = TX_TYPE_KEYS.map((o) => ({ value: o.value, label: tTx(o.labelKey) }))
  const txOrderingOptions: SelectOption<TransactionsOrderingValue | typeof NO_DEFAULT>[] = [
    { value: NO_DEFAULT, label: defaultOptionLabel(tTx(labelKeyFor(TX_ORDERING_KEYS, PAGE_BUILTIN_DEFAULTS.transactions.ordering))) },
    ...TX_ORDERING_KEYS.map((o) => ({ value: o.value, label: tTx(o.labelKey) })),
  ]
  const transfersRangeOptions: SelectOption<RangePreset | typeof NO_DEFAULT>[] = [
    { value: NO_DEFAULT, label: defaultOptionLabel(t(labelKeyFor(RANGE_KEYS, PAGE_BUILTIN_DEFAULTS.transfers.range))) },
    ...RANGE_KEYS.map((o) => ({ value: o.value, label: t(o.labelKey) })),
  ]

  // Resolved in the body, not inside the JSX: the literal-string lint only
  // recognizes the unaliased t() callee, and the MultiSelect placeholder
  // interpolates the page's own "all types" wording (the same key the
  // page's type filter uses).
  const txTypePlaceholder = defaultOptionLabel(tTx('filters.allTypes'))

  // Rows stay disabled until the blob has arrived: every save reads the
  // other facets from it, so a cold-cache save must not write nulls over
  // facets whose values were never loaded. They stay disabled while a
  // save (PATCH + its refetch) is in flight too, so a fresh edit cannot
  // open against a blob that save is about to replace.
  const loaded = data !== undefined
  const saving = updateSettings.isPending

  const current = settingsToPatch(data)
  const txTypeValue = current.transactions!.type ?? []
  const txTypeDisplay =
    txTypeValue.length === 0
      ? txTypePlaceholder
      : txTypeValue.length === 1
        ? (optionLabel(txTypeOptions, txTypeValue[0]) ?? txTypePlaceholder)
        : tCommon('multiSelect.selectedCount', { count: txTypeValue.length })

  return (
    <div className="space-y-6">
      <div>
        <h4 className="text-sm font-medium text-text mb-1">{t('workspaceSettings.defaults.title')}</h4>
        <p className="text-sm text-text-muted min-w-0 break-words">
          {t('workspaceSettings.defaults.forWorkspace', {
            workspace: workspace?.name ?? t('workspaceSelector.noWorkspace'),
          })}
        </p>
      </div>

      <div>
        <p className={labelClass}>{t('workspaceSettings.defaults.plannedGroup')}</p>
        <div className="divide-y divide-border">
          <PreferenceRow<PlannedStatusValue | typeof NO_DEFAULT>
            value={current.planned!.status ?? NO_DEFAULT}
            label={t('workspaceSettings.defaults.plannedStatus')}
            display={<span className="truncate">{optionLabel(plannedStatusOptions, current.planned!.status ?? NO_DEFAULT)}</span>}
            renderEditor={choiceEditor(plannedStatusOptions, t('workspaceSettings.defaults.plannedStatus'))}
            onSave={(status) =>
              saveSettings((latest) => ({
                ...latest,
                planned: { ...latest.planned!, status: status === NO_DEFAULT ? null : status },
              }))
            }
            disabled={!loaded || saving}
          />
          <PreferenceRow<RangePreset | typeof NO_DEFAULT>
            value={current.planned!.range ?? NO_DEFAULT}
            label={t('workspaceSettings.defaults.plannedRange')}
            display={<span className="truncate">{optionLabel(plannedRangeOptions, current.planned!.range ?? NO_DEFAULT)}</span>}
            renderEditor={choiceEditor(plannedRangeOptions, t('workspaceSettings.defaults.plannedRange'))}
            onSave={(range) =>
              saveSettings((latest) => ({
                ...latest,
                planned: { ...latest.planned!, range: range === NO_DEFAULT ? null : range },
              }))
            }
            disabled={!loaded || saving}
          />
          <PreferenceRow<PlannedViewValue | typeof NO_DEFAULT>
            value={current.planned!.view ?? NO_DEFAULT}
            label={t('workspaceSettings.defaults.plannedView')}
            display={<span className="truncate">{optionLabel(plannedViewOptions, current.planned!.view ?? NO_DEFAULT)}</span>}
            renderEditor={choiceEditor(plannedViewOptions, t('workspaceSettings.defaults.plannedView'))}
            onSave={(view) =>
              saveSettings((latest) => ({
                ...latest,
                planned: { ...latest.planned!, view: view === NO_DEFAULT ? null : view },
              }))
            }
            disabled={!loaded || saving}
          />
          <PreferenceRow<PlannedOrderingValue | typeof NO_DEFAULT>
            value={current.planned!.ordering ?? NO_DEFAULT}
            label={t('workspaceSettings.defaults.plannedOrdering')}
            display={<span className="truncate">{optionLabel(plannedOrderingOptions, current.planned!.ordering ?? NO_DEFAULT)}</span>}
            renderEditor={choiceEditor(plannedOrderingOptions, t('workspaceSettings.defaults.plannedOrdering'))}
            onSave={(ordering) =>
              saveSettings((latest) => ({
                ...latest,
                planned: { ...latest.planned!, ordering: ordering === NO_DEFAULT ? null : ordering },
              }))
            }
            disabled={!loaded || saving}
          />
        </div>
      </div>

      <div>
        <p className={labelClass}>{t('workspaceSettings.defaults.transactionsGroup')}</p>
        <div className="divide-y divide-border">
          <PreferenceRow<RangePreset | typeof NO_DEFAULT>
            value={current.transactions!.range ?? NO_DEFAULT}
            label={t('workspaceSettings.defaults.txRange')}
            display={<span className="truncate">{optionLabel(txRangeOptions, current.transactions!.range ?? NO_DEFAULT)}</span>}
            renderEditor={choiceEditor(txRangeOptions, t('workspaceSettings.defaults.txRange'))}
            onSave={(range) =>
              saveSettings((latest) => ({
                ...latest,
                transactions: { ...latest.transactions!, range: range === NO_DEFAULT ? null : range },
              }))
            }
            disabled={!loaded || saving}
          />
          {/* The type facet commits when its editor closes (a fine-pointer
              blur, the sheet's Save button on phones): a multi-select's
              toggles only update the draft, and EditableField closes its
              editor after a commit, so committing per toggle is not
              representable. */}
          <PreferenceRow<TransactionType[]>
            value={txTypeValue}
            label={t('workspaceSettings.defaults.txType')}
            display={<span className="truncate">{txTypeDisplay}</span>}
            renderEditor={(bag) => (
              <FieldEditorShell bag={bag} escapeOnly>
                <MultiSelect
                  values={bag.value}
                  onChange={(values) => bag.onChange(values)}
                  options={txTypeOptions}
                  aria-label={t('workspaceSettings.defaults.txType')}
                  placeholder={txTypePlaceholder}
                  className="w-full"
                />
              </FieldEditorShell>
            )}
            onSave={(types) =>
              saveSettings((latest) => ({
                ...latest,
                transactions: { ...latest.transactions!, type: types.length === 0 ? null : types },
              }))
            }
            disabled={!loaded || saving}
            isUnchanged={sameTypes}
          />
          <PreferenceRow<TransactionsOrderingValue | typeof NO_DEFAULT>
            value={current.transactions!.ordering ?? NO_DEFAULT}
            label={t('workspaceSettings.defaults.txOrdering')}
            display={<span className="truncate">{optionLabel(txOrderingOptions, current.transactions!.ordering ?? NO_DEFAULT)}</span>}
            renderEditor={choiceEditor(txOrderingOptions, t('workspaceSettings.defaults.txOrdering'))}
            onSave={(ordering) =>
              saveSettings((latest) => ({
                ...latest,
                transactions: { ...latest.transactions!, ordering: ordering === NO_DEFAULT ? null : ordering },
              }))
            }
            disabled={!loaded || saving}
          />
        </div>
      </div>

      <div>
        <p className={labelClass}>{t('workspaceSettings.defaults.transfersGroup')}</p>
        <div className="divide-y divide-border">
          <PreferenceRow<RangePreset | typeof NO_DEFAULT>
            value={current.transfers!.range ?? NO_DEFAULT}
            label={t('workspaceSettings.defaults.transfersRange')}
            display={<span className="truncate">{optionLabel(transfersRangeOptions, current.transfers!.range ?? NO_DEFAULT)}</span>}
            renderEditor={choiceEditor(transfersRangeOptions, t('workspaceSettings.defaults.transfersRange'))}
            onSave={(range) =>
              saveSettings((latest) => ({
                ...latest,
                transfers: { ...latest.transfers!, range: range === NO_DEFAULT ? null : range },
              }))
            }
            disabled={!loaded || saving}
          />
        </div>
      </div>
    </div>
  )
}
