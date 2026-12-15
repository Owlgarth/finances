import { Fragment } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Budget } from '../../types'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { triggerLabelText, useListboxPanel, type ListboxOption } from '../../hooks/useListboxPanel'
import { useBudgets, useWorkspaceCategories } from '../../hooks/useDomain'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { NO_CATEGORY } from '../../utils/categorySelect'
import BottomSheet from '../common/BottomSheet'
import { recordGlyph } from '../common/IconColorPicker'
import {
  DropdownOptionRow,
  EmptyOptions,
  PanelSearchInput,
  SheetOptionRow,
  floatingListboxPanelClass,
  listboxTriggerBaseClass,
} from '../common/listboxParts'

/** Resting trigger label for a value no option holds (an archived category
 *  with no stored row passed): a non-breaking space, like Select's empty
 *  trigger. Authored escape sequence - never a raw nbsp byte. */
const NO_SELECTION_LABEL = '\u00A0'

/** The minimal category shape the picker groups and renders. The wire's
 *  Category and an edited row's stored category both satisfy it. The
 *  appearance keys are optional: a stored row named by id alone (the
 *  transaction form's copy source, whose wire row carries only flat
 *  category fields) has none and renders without a glyph. */
interface PickerCategory {
  id: number
  budget_id: number
  name: string
  icon?: string | null
  color?: string | null
}

export interface CategoryPickerProps {
  /** Currently chosen category id (controlled). null = Uncategorized. */
  value: number | null
  /** Called with the chosen category id; null when the Uncategorized row is
   *  picked (the sentinel value never leaks out of the picker). */
  onChange: (categoryId: number | null) => void
  /** A row being edited names this category but the active list no longer
   *  holds it (archived since the row was saved): it is added back under
   *  its budget so the trigger keeps showing the row's own value instead
   *  of reading as an empty field. Absent on creates. */
  storedCategory?: PickerCategory | null
  /** Associates a visible `<label htmlFor={id}>` with the trigger button. */
  id?: string
  /** Width/layout pass-through. The base carries no width: pass `w-full`
   *  for form-grid triggers - exactly one width class. */
  className?: string
}

/** One budget's rows under one heading. A null heading renders the rows
 *  without one: the single-active-budget case omits headings entirely, and
 *  rows whose budget is not even known by name (deleted) get a heading-less
 *  trailing group rather than disappearing. */
interface PickerGroup {
  budgetId: number
  heading: string | null
  items: PickerCategory[]
}

/** Display group over the hook's FILTERED option list: the heading plus the
 *  rows with their flat indices into filteredOptions, so optionId, the
 *  highlight ring and activation stay aligned with the hook's index space
 *  while the heading and divider rows between the options are skipped by
 *  keyboard nav (the hook counts options only). */
interface DisplayGroup {
  heading: string | null
  items: Array<{ opt: ListboxOption<number>; index: number }>
}

/**
 * Category picker for the transaction forms: one list of every active
 * category of the workspace, grouped under its budget's name (main budget
 * first, then budget order), searchable across all groups, with the
 * Uncategorized row first. Rows that outlive their budget - still-active
 * categories of an archived budget, an edited row's stored category - trail
 * after the active budgets under that budget's own name, so a same-named
 * category in another budget stays distinguishable. With a single active
 * budget the active headings are omitted and the budget suffix drops off
 * the chosen value with them (archived budgets' groups always carry their
 * name). A sibling consumer of useListboxPanel alongside Select and
 * PeriodPicker: shared trigger/panel machinery, picker-specific grouping.
 */
export default function CategoryPicker({
  value,
  onChange,
  storedCategory = null,
  id,
  className,
}: CategoryPickerProps) {
  const { t } = useTranslation('common')
  const { isMobile } = useBreakpoint()
  const { workspace } = useWorkspace()
  // Archived-inclusive under one key: the active budgets drive the groups,
  // and the inactive ones lend their names to the groups of the rows that
  // outlive them (still-active categories, an edited row's stored
  // category). The active-only derivation filters is_active itself - the
  // same one-query pattern the budget detail page applies to its
  // categories.
  const { data: allBudgets = [] } = useBudgets(true)
  const { data: categories = [] } = useWorkspaceCategories(false)

  const budgets = allBudgets.filter((b) => b.is_active)
  const multiBudget = budgets.length > 1
  // Main budget first: the workspace's default, else the first by display
  // order (the list endpoint's order); the rest follow in list order.
  const mainBudget = budgets.find((b) => b.id === workspace?.default_budget_id) ?? budgets[0]
  const orderedBudgets = mainBudget ? [mainBudget, ...budgets.filter((b) => b !== mainBudget)] : []

  // Group heading for a budget: an archived budget's group always carries
  // its name (the only label those rows get); active groups are named only
  // when there is more than one active budget. No budget (deleted) - no
  // heading.
  const headingForBudget = (budget: Budget | undefined): string | null => {
    if (budget === undefined) return null
    if (!budget.is_active) return budget.name
    return multiBudget ? budget.name : null
  }

  // Groups in display order. Empty budgets are omitted: a heading with
  // nothing under it has nothing to pick. The stored category joins its
  // budget's group (after the active rows) or, when even its budget's name
  // is gone (deleted budget), a heading-less trailing group.
  const groups: PickerGroup[] = []
  for (const budget of orderedBudgets) {
    const items = categories.filter((c) => c.budget_id === budget.id)
    if (items.length === 0) continue
    groups.push({ budgetId: budget.id, heading: headingForBudget(budget), items })
  }
  // Active categories whose budget is archived keep their rows too - the
  // per-budget pickers they replaced showed them, and dropping them here
  // would read a chosen one as an empty field. Each such budget gets its
  // own named group after the active budgets, in list order.
  for (const budget of allBudgets) {
    if (budget.is_active) continue
    const items = categories.filter((c) => c.budget_id === budget.id)
    if (items.length === 0) continue
    groups.push({ budgetId: budget.id, heading: headingForBudget(budget), items })
  }
  // Categories whose budget is not even known by name (deleted) trail in
  // one heading-less group.
  const knownBudgetIds = new Set(allBudgets.map((b) => b.id))
  const namelessBudgetCategories = categories.filter((c) => !knownBudgetIds.has(c.budget_id))
  if (namelessBudgetCategories.length > 0) {
    groups.push({ budgetId: -1, heading: null, items: namelessBudgetCategories })
  }
  const storedMissing =
    storedCategory !== null && !categories.some((c) => c.id === storedCategory.id)
  if (storedCategory !== null && storedMissing) {
    const group = groups.find((g) => g.budgetId === storedCategory.budget_id)
    if (group) group.items.push(storedCategory)
    else
      groups.push({
        budgetId: storedCategory.budget_id,
        heading: headingForBudget(allBudgets.find((b) => b.id === storedCategory.budget_id)),
        items: [storedCategory],
      })
  }

  // Category id -> the heading it renders under; also the chosen value's
  // suffix source (null with one active budget or an unnamed budget - no
  // suffix).
  const headingByCategoryId = new Map<number, string | null>()
  for (const group of groups) {
    for (const item of group.items) headingByCategoryId.set(item.id, group.heading)
  }

  const uncategorizedLabel = t('categoryPicker.uncategorized')
  // The Uncategorized sentinel FIRST, then the groups' rows in display
  // order. Plain string labels so the search and type-ahead match the
  // category names (and the sentinel) across all groups; each category's
  // glyph rides the leading slot, which the matcher never reads. A stored
  // row without appearance keys normalizes to no glyph, like any category
  // with none stored.
  const options: ListboxOption<number>[] = [
    { value: NO_CATEGORY, label: uncategorizedLabel },
    ...groups.flatMap((group) =>
      group.items.map((item) => ({
        value: item.id,
        label: item.name,
        leading: recordGlyph({ icon: item.icon ?? null, color: item.color ?? null }),
      })),
    ),
  ]

  const chosenValue = value ?? NO_CATEGORY
  const selectedIndex = options.findIndex((opt) => opt.value === chosenValue)
  const chosen = selectedIndex >= 0 ? options[selectedIndex] : null
  // Muted "(Budget)" suffix on the chosen value: carries the grouping the
  // closed panel cannot show. Uncategorized never has one.
  const chosenHeading =
    chosen !== null && chosen.value !== NO_CATEGORY
      ? (headingByCategoryId.get(chosen.value) ?? null)
      : null
  const chosenSuffix = chosenHeading !== null ? ` (${chosenHeading})` : null

  // `selectIndex` below is a hoisted function declaration, so referencing
  // it here is safe: it is only invoked from event handlers after render,
  // by which time the hook returns its body closes over are initialized
  // (no TDZ at call time) - same note as Select.
  const {
    open,
    setOpen,
    highlightedIndex,
    searchQuery,
    filteredOptions,
    wrapperRef,
    triggerRef,
    sheetListRef,
    panelRef,
    floatingPanelStyle,
    optionId,
    sheetTitle: resolvedSheetTitle,
    sheetTitleId,
    openPanel,
    closePanel,
    handleTriggerKeyDown,
    handleSearchKeyDown,
    handleSearchChange,
  } = useListboxPanel({
    options,
    searchable: true,
    disabled: false,
    isMobile,
    // The desktop panel portals to the body at fixed viewport coordinates:
    // the form shells' inner scroll containers (FormPage's overflow-y-auto
    // body) clip an anchored panel off after its first rows. The phone
    // sheet path below is untouched.
    floating: true,
    initialHighlightIndex: selectedIndex >= 0 ? selectedIndex : 0,
    onActivate: selectIndex,
    getSheetTitle: resolveSheetTitle,
  })

  // Pick the highlighted option and close, mapping the sentinel back to
  // null - identical semantics to Select's selectIndex (no toggle-off).
  function selectIndex(i: number) {
    const opt = filteredOptions[i]
    if (!opt) return
    onChange(opt.value === NO_CATEGORY ? null : opt.value)
    closePanel(true)
  }

  // The sheet's title, read when the panel opens. The label lookup reads
  // the DOM, so it runs in the handler the hook calls at the open edge,
  // never in render; the associated `<label>` text wins over the default.
  function resolveSheetTitle(): string {
    const labelText = triggerLabelText(triggerRef.current)
    if (labelText) return labelText
    return t('categoryPicker.sheetTitle')
  }

  // Display groups over the FILTERED list, so a search that empties a
  // budget's rows drops its heading too: consecutive same-heading runs.
  // Equal headings from different budgets merge only when adjacent, which
  // is also how they read visually.
  const displayGroups = filteredOptions.reduce<DisplayGroup[]>((acc, opt, index) => {
    const heading = opt.value === NO_CATEGORY ? null : (headingByCategoryId.get(opt.value) ?? null)
    const last = acc[acc.length - 1]
    if (last && last.heading === heading) last.items.push({ opt, index })
    else acc.push({ heading, items: [{ opt, index }] })
    return acc
  }, [])

  return (
    <div ref={wrapperRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        id={id}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('categoryPicker.ariaLabel')}
        aria-activedescendant={open && !isMobile && highlightedIndex >= 0 ? optionId(highlightedIndex) : undefined}
        onClick={() => (open ? setOpen(false) : openPanel())}
        onKeyDown={handleTriggerKeyDown}
        className={listboxTriggerBaseClass + (className ?? '')}
      >
        {chosen !== null ? (
          <span className="truncate">
            {chosen.label}
            {chosenSuffix !== null && <span className="text-text-muted">{chosenSuffix}</span>}
          </span>
        ) : (
          <span className="truncate text-text-muted">{NO_SELECTION_LABEL}</span>
        )}
        <ChevronDown
          size={12}
          className={'text-text-muted shrink-0 transition-transform ' + (open ? 'rotate-180' : '')}
        />
      </button>

      {/* Mobile panel: bottom sheet with the search in the pinned header
          band. Rendered whenever mobile (not gated on `open`) so
          BottomSheet can play its exit animation. */}
      {isMobile && (
        <BottomSheet
          open={open}
          onClose={() => closePanel(true)}
          aria-labelledby={sheetTitleId}
          header={
            <>
              <h2 id={sheetTitleId} className="px-4 pt-1 pb-4 text-base font-semibold text-text">
                {resolvedSheetTitle}
              </h2>
              <PanelSearchInput
                value={searchQuery}
                onChange={(v) => handleSearchChange(v, false)}
                onKeyDown={handleSearchKeyDown}
                variant="sheet"
              />
            </>
          }
        >
          <div ref={sheetListRef} role="listbox" className="pb-1">
            {displayGroups.length === 0 ? (
              <EmptyOptions variant="sheet" />
            ) : (
              displayGroups.map((group, gi) => (
                <Fragment key={gi}>
                  {gi > 0 && <div className="h-px bg-border my-1 mx-2" aria-hidden="true" />}
                  {group.heading !== null && (
                    <div
                      className="px-4 py-1.5 font-mono text-[10px] uppercase tracking-wider text-text-muted/60"
                      aria-hidden="true"
                    >
                      {group.heading}
                    </div>
                  )}
                  {group.items.map((item) => (
                    <SheetOptionRow
                      key={item.opt.value}
                      label={item.opt.label}
                      leading={item.opt.leading}
                      selected={item.opt.value === chosenValue}
                      onClick={() => selectIndex(item.index)}
                    />
                  ))}
                </Fragment>
              ))
            )}
          </div>
        </BottomSheet>
      )}

      {/* Desktop panel: dropdown with keyboard nav + type-ahead, group
          headings and dividers between the groups (both aria-hidden - the
          rows carry the names, the headings carry the budgets). Portaled to
          the body at fixed viewport coordinates so no form shell's scroll
          container clips it; the hook closes the panel on any scroll so the
          fixed coordinates never drift, and flips/clamps it above the
          trigger near the viewport bottom. z-popover paints over the sticky
          footer bands the panel opens across; option ids keep
          aria-activedescendant working across the portal. */}
      {open && !isMobile && floatingPanelStyle && (
        createPortal(
          <div
            ref={panelRef}
            role="listbox"
            aria-label={t('categoryPicker.ariaLabel')}
            className={floatingListboxPanelClass}
            style={floatingPanelStyle}
          >
            <PanelSearchInput
              value={searchQuery}
              onChange={(v) => handleSearchChange(v, true)}
              onKeyDown={handleSearchKeyDown}
              variant="dropdown"
            />
            {displayGroups.length === 0 ? (
              <EmptyOptions variant="dropdown" />
            ) : (
              displayGroups.map((group, gi) => (
                <Fragment key={gi}>
                  {gi > 0 && <div className="h-px bg-border my-1 mx-2" aria-hidden="true" />}
                  {group.heading !== null && (
                    <div
                      className="px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-text-muted/60"
                      aria-hidden="true"
                    >
                      {group.heading}
                    </div>
                  )}
                  {group.items.map((item) => (
                    <DropdownOptionRow
                      key={item.opt.value}
                      id={optionId(item.index)}
                      label={item.opt.label}
                      leading={item.opt.leading}
                      selected={item.opt.value === chosenValue}
                      highlighted={item.index === highlightedIndex}
                      onClick={() => selectIndex(item.index)}
                    />
                  ))}
                </Fragment>
              ))
            )}
          </div>,
          document.body,
        )
      )}
    </div>
  )
}
