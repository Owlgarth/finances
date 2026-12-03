import { Fragment } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useListboxPanel, type ListboxOption } from '../../hooks/useListboxPanel'
import { useBudgets, useWorkspaceCategories } from '../../hooks/useDomain'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { NO_CATEGORY } from '../../utils/categorySelect'
import BottomSheet from '../common/BottomSheet'
import {
  DropdownOptionRow,
  EmptyOptions,
  PanelSearchInput,
  SheetOptionRow,
  listboxPanelClass,
  listboxTriggerBaseClass,
} from '../common/listboxParts'

/** Resting trigger label for a value no option holds (an archived category
 *  with no stored row passed): a non-breaking space, like Select's empty
 *  trigger. Authored escape sequence - never a raw nbsp byte. */
const NO_SELECTION_LABEL = '\u00A0'

/** The minimal category shape the picker groups and renders. The wire's
 *  Category and an edited row's stored category both satisfy it. */
interface PickerCategory {
  id: number
  budget_id: number
  name: string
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
 *  without one: the single-budget case omits headings entirely, and a
 *  stored category whose budget is no longer loaded (archived budget) gets
 *  a heading-less trailing group rather than disappearing. */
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
 * Uncategorized row first. With a single budget the headings are omitted
 * and the budget suffix drops off the chosen value with them. A sibling
 * consumer of useListboxPanel alongside Select and PeriodPicker: shared
 * trigger/panel machinery, picker-specific grouping.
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
  const { data: budgets = [] } = useBudgets(false)
  const { data: categories = [] } = useWorkspaceCategories(false)

  const multiBudget = budgets.length > 1
  // Main budget first: the workspace's default, else the first by display
  // order (the list endpoint's order); the rest follow in list order.
  const mainBudget = budgets.find((b) => b.id === workspace?.default_budget_id) ?? budgets[0]
  const orderedBudgets = mainBudget ? [mainBudget, ...budgets.filter((b) => b !== mainBudget)] : []

  // Groups in display order. Empty budgets are omitted: a heading with
  // nothing under it has nothing to pick. The stored category joins its
  // budget's group (after the active rows) or, when its budget is no longer
  // loaded, a heading-less trailing group.
  const groups: PickerGroup[] = []
  for (const budget of orderedBudgets) {
    const items = categories.filter((c) => c.budget_id === budget.id)
    if (items.length === 0) continue
    groups.push({ budgetId: budget.id, heading: multiBudget ? budget.name : null, items })
  }
  // Active categories whose budget is not among the loaded (active) budgets
  // keep their rows too, in one heading-less trailing group - the per-budget
  // pickers they replace showed them, and dropping them here would read a
  // chosen one as an empty field.
  const knownBudgetIds = new Set(orderedBudgets.map((b) => b.id))
  const orphanCategories = categories.filter((c) => !knownBudgetIds.has(c.budget_id))
  if (orphanCategories.length > 0) {
    groups.push({ budgetId: -1, heading: null, items: orphanCategories })
  }
  const storedMissing =
    storedCategory !== null && !categories.some((c) => c.id === storedCategory.id)
  if (storedCategory !== null && storedMissing) {
    const group = groups.find((g) => g.budgetId === storedCategory.budget_id)
    if (group) group.items.push(storedCategory)
    else groups.push({ budgetId: storedCategory.budget_id, heading: null, items: [storedCategory] })
  }

  // Category id -> the heading it renders under; also the chosen value's
  // suffix source (null with one budget or an unloaded budget - no suffix).
  const headingByCategoryId = new Map<number, string | null>()
  for (const group of groups) {
    for (const item of group.items) headingByCategoryId.set(item.id, group.heading)
  }

  const uncategorizedLabel = t('categoryPicker.uncategorized')
  // The Uncategorized sentinel FIRST, then the groups' rows in display
  // order. Plain string labels so the search and type-ahead match the
  // category names (and the sentinel) across all groups.
  const options: ListboxOption<number>[] = [
    { value: NO_CATEGORY, label: uncategorizedLabel },
    ...groups.flatMap((group) => group.items.map((item) => ({ value: item.id, label: item.name }))),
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
    const labelText = triggerRef.current?.labels?.[0]?.textContent?.trim()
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
            className={`${listboxPanelClass} z-popover`}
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
