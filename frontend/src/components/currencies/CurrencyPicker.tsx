import { Fragment } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, ChevronDown, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useListboxPanel, type ListboxOption } from '../../hooks/useListboxPanel'
import { getLanguage } from '../../utils/format'
import {
  currencyName,
  matchesCurrency,
  SUGGESTED_BY_LANGUAGE,
  type CurrencyRef,
} from '../../utils/currencyNames'
import BottomSheet from '../common/BottomSheet'
import {
  DropdownOptionRow,
  EmptyOptions,
  PanelSearchInput,
  SheetOptionRow,
  listboxPanelClass,
  listboxTriggerBaseClass,
} from '../common/listboxParts'

/** Resting trigger label with nothing selected: a non-breaking space, like
 *  Select's empty trigger - a plain space collapses and the trigger loses
 *  height. Authored escape sequence, never a raw nbsp byte. */
const NO_SELECTION_LABEL = '\u00A0'

/** Value of the add-currency pseudo-option appended to the hook's options
 *  when the caller passes `onAdd`. Underscores cannot collide with a real
 *  ISO 4217 code (3 uppercase letters) or the custom form's code pattern
 *  (3-8 uppercase letters), so no currency row can ever match it. */
const ADD_ACTION_VALUE = '__add__'

/** One display group over the hook's FILTERED option list: the heading plus
 *  the rows with their flat indices into filteredOptions, so optionId, the
 *  highlight ring and activation stay aligned with the hook's index space
 *  while the heading and divider rows between the options are skipped by
 *  keyboard nav (the hook counts options only). */
interface DisplayGroup {
  heading: string | null
  items: Array<{ opt: ListboxOption<string>; index: number }>
}

interface CurrencyPickerBase {
  /** The pickable rows: the caller's currency data (the enabled list, the
   *  catalog minus the enabled set, or a pre-auth static list). */
  currencies: CurrencyRef[]
  /** The set's main currency code, led first in the suggested group when it
   *  appears in `currencies`. Defaults to the list's first entry - the
   *  enabled list is returned primary-first. Pass it explicitly when the
   *  list's head is not the main currency (the settings add field passes
   *  the enabled list's first even though that row is excluded from the
   *  options, so the suggested group is the language defaults alone). */
  primaryCode?: string
  /** Muted trigger text with nothing selected. */
  placeholder?: string
  /** Title of the phone sheet. Defaults to `aria-label`, then the trigger's
   *  `<label htmlFor>` text, then `placeholder`, then the namespace default. */
  sheetTitle?: string
  /** Accessible label; required when no visible `<label htmlFor>` is associated. */
  'aria-label'?: string
  /** Associates a visible `<label htmlFor={id}>` with the trigger button. */
  id?: string
  /** Disable the trigger (e.g. the currency locked to the picked account). */
  disabled?: boolean
  /** When set, the list ends with an "Add another currency..." action row:
   *  a pseudo-option (aria-selected false, its own activation branch) whose
   *  activation fires the callback and closes the panel - never a pick.
   *  Form hosts open their add-currency sheet from it; the permission gate
   *  is the caller's (the row renders only for owners and admins). */
  onAdd?: () => void
  /** Error message. Applies the error treatment to the trigger + renders the message below. */
  error?: string
  /** Width/layout pass-through. The base carries no width: pass `w-full`
   *  for form-grid triggers - exactly one width class. */
  className?: string
}

export type CurrencyPickerProps = CurrencyPickerBase &
  (
    | { mode: 'single'; value: string | null; onChange: (code: string) => void }
    | { mode: 'multi'; values: string[]; onChange: (codes: string[]) => void }
  )

/**
 * The one currency picker: every row reads code, name in the UI language
 * and symbol; a "Suggested" group (the caller's main currency, then the
 * interface language's defaults) leads an A-Z run; search matches the code,
 * the translated name, the English catalog name and the symbol, with
 * diacritics as typed. Single mode mirrors Select (pick closes, mono
 * trigger, error row); multi mode mirrors MultiSelect (toggle keeps the
 * panel open, count badge). Adaptive like both: a body-portaled panel at
 * fixed coordinates on desktop - every host is an in-flow form surface
 * whose scroll containers would clip an anchored panel - and a bottom
 * sheet on mobile. Callers pass their currency data and selection
 * handlers; the naming, ordering and search live here. An optional trailing
 * add-currency action row (`onAdd`) lets a form host open its add sheet
 * from inside the list; the caller gates it on the manage-currencies
 * permission.
 */
export default function CurrencyPicker(props: CurrencyPickerProps) {
  const {
    currencies,
    primaryCode,
    placeholder,
    sheetTitle,
    'aria-label': ariaLabel,
    id,
    disabled = false,
    onAdd,
    error,
    className,
  } = props
  const { t } = useTranslation('common')
  const { isMobile } = useBreakpoint()

  // Display order: the suggested group first (the main currency, then this
  // language's defaults that exist in the list), then every other currency
  // A-Z by code. A custom code is in no language default, so it lands in
  // the A-Z run under its stored name.
  const lang = getLanguage()
  const suggestedLabel = t('currencyPicker.suggested')
  const byCode = new Map(currencies.map((c) => [c.code, c]))
  const headCode = primaryCode ?? currencies[0]?.code
  const suggestedCodes: string[] = []
  if (headCode !== undefined && byCode.has(headCode)) suggestedCodes.push(headCode)
  for (const code of SUGGESTED_BY_LANGUAGE[lang] ?? SUGGESTED_BY_LANGUAGE.en) {
    if (code !== headCode && byCode.has(code) && !suggestedCodes.includes(code)) {
      suggestedCodes.push(code)
    }
  }
  const suggestedSet = new Set(suggestedCodes)
  const suggested = suggestedCodes
    .map((code) => byCode.get(code))
    .filter((c): c is CurrencyRef => c !== undefined)
  const rest = currencies
    .filter((c) => !suggestedSet.has(c.code))
    .sort((a, b) => a.code.localeCompare(b.code))
  const ordered = [...suggested, ...rest]

  // One row per currency: the code in JetBrains Mono, the name in the UI
  // language (a custom code falls back to its stored name), the symbol in
  // the shared right-hand slot. The label is a node, so type-ahead matches
  // the raw value - the code - which is why the search predicate below
  // carries the broader matching.
  const options: ListboxOption<string>[] = [
    ...ordered.map((c) => ({
      value: c.code,
      label: (
        <>
          <span className="font-mono">{c.code}</span>
          <span className="ml-2">{currencyName(c.code, c.name)}</span>
        </>
      ),
      secondary: c.symbol,
    })),
    // The add-currency pseudo-option, appended LAST so arrows / Home / End /
    // type-ahead treat it as an ordinary option: End lands on it, Enter on it
    // opens the caller's add flow (activateIndex branches on the sentinel -
    // activation, never a selection). The label is a plain string, so it
    // renders through the same row components as the currency rows.
    ...(onAdd !== undefined ? [{ value: ADD_ACTION_VALUE, label: t('currencyPicker.addAction') }] : []),
  ]

  // Selection, per mode: multi works on the values array, single on the one
  // code (null = placeholder). Bundled per branch, so neither handler can
  // ever be called with the other mode's payload.
  const multi = props.mode === 'multi' ? { values: props.values, onChange: props.onChange } : null
  const single = props.mode === 'single' ? { onChange: props.onChange, code: props.value } : null
  const singleCode = single !== null ? single.code : null
  const selected = new Set(multi?.values ?? [])
  const isSelected = (code: string) => (multi !== null ? selected.has(code) : single !== null && code === single.code)
  const firstSelectedIndex = options.findIndex((opt) => isSelected(opt.value))

  // Trigger label: single mirrors Select (the picked row's label or the
  // placeholder), multi mirrors MultiSelect (the only pick's label, then
  // the count). A value the list no longer holds reads as the placeholder,
  // like Select's missing-value contract.
  const countLabel = (n: number) => t('multiSelect.selectedCount', { count: n })
  const triggerNode =
    multi !== null
      ? multi.values.length === 0
        ? (placeholder ?? NO_SELECTION_LABEL)
        : multi.values.length === 1
          ? (options.find((opt) => opt.value === multi.values[0])?.label ?? countLabel(1))
          : countLabel(multi.values.length)
      : singleCode !== null
        ? (options.find((opt) => opt.value === singleCode)?.label ?? (placeholder ?? NO_SELECTION_LABEL))
        : (placeholder ?? NO_SELECTION_LABEL)
  const hasSelection = multi !== null ? multi.values.length > 0 : singleCode !== null

  // The panel's search matches more than the rendered label: the code, the
  // name in the UI language, the English catalog name, and the symbol.
  // Diacritics stay as typed ("Szwajcar" reaches CHF in Polish). The add
  // action always matches: a search that misses every currency is exactly
  // when adding one matters, so the row stays at the list's end under any
  // query (and is then the Enter target of an empty result set).
  function matchesSearch(opt: ListboxOption<string>, query: string): boolean {
    if (opt.value === ADD_ACTION_VALUE) return true
    const currency = byCode.get(opt.value)
    return currency !== undefined && matchesCurrency(query, currency, lang)
  }

  // activateIndex and resolveSheetTitle below are hoisted function
  // declarations, so referencing them here is safe: they are only invoked
  // from event handlers after render, by which time the closures are
  // initialized (no TDZ at call time) - same note as Select.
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
    // Search is always on: a currency list is a scan-the-catalog surface,
    // and a short enabled list keeps type-to-narrow too.
    searchable: true,
    disabled,
    isMobile,
    // Body-portaled placement at fixed coordinates: every host is an
    // in-flow form surface (form pages' scroll bodies, the account form
    // modal, the settings panel) whose scroll containers would clip an
    // anchored panel. The hook closes the panel on any scroll so the
    // coordinates never drift; the phone sheet path below is untouched.
    floating: true,
    matches: matchesSearch,
    initialHighlightIndex: firstSelectedIndex >= 0 ? firstSelectedIndex : 0,
    onActivate: activateIndex,
    getSheetTitle: resolveSheetTitle,
  })

  // Single mode picks and closes; multi mode toggles and stays open. The
  // add-currency pseudo-option is activation, not selection: it fires the
  // caller's callback and closes, never routing through onChange.
  function activateIndex(i: number) {
    const opt = filteredOptions[i]
    if (!opt) return
    if (opt.value === ADD_ACTION_VALUE) {
      onAdd?.()
      closePanel(true)
      return
    }
    if (multi !== null) {
      multi.onChange(
        selected.has(opt.value) ? multi.values.filter((v) => v !== opt.value) : [...multi.values, opt.value],
      )
    } else if (single !== null) {
      single.onChange(opt.value)
      closePanel(true)
    }
  }

  // The sheet's title, read when the panel opens. The label lookup reads
  // the DOM, so it runs in the handler the hook calls at the open edge,
  // never in render. An explicit title wins, then the trigger's accessible
  // name, then its visible label, then the placeholder.
  function resolveSheetTitle(): string | undefined {
    if (sheetTitle) return sheetTitle
    if (ariaLabel) return ariaLabel
    const labelText = triggerRef.current?.labels?.[0]?.textContent?.trim()
    if (labelText) return labelText
    return placeholder || t('currencyPicker.defaultSheetLabel')
  }

  // Display groups over the FILTERED list, so a search that empties the
  // suggested group drops its heading too: consecutive same-heading runs.
  // The add-currency pseudo-option sits OUTSIDE the groups (it always
  // matches, so it is filteredOptions' last entry whenever present) and
  // renders as its own divider-separated row at the list's end.
  const addActionIndex = onAdd !== undefined ? filteredOptions.length - 1 : -1
  const addActionLabel = addActionIndex >= 0 ? t('currencyPicker.addAction') : null
  const currencyMatches = addActionIndex >= 0 ? filteredOptions.slice(0, -1) : filteredOptions
  const displayGroups = currencyMatches.reduce<DisplayGroup[]>((acc, opt, index) => {
    const heading = suggestedSet.has(opt.value) ? suggestedLabel : null
    const last = acc[acc.length - 1]
    if (last && last.heading === heading) last.items.push({ opt, index })
    else acc.push({ heading, items: [{ opt, index }] })
    return acc
  }, [])

  // Single triggers render in JetBrains Mono like the currency code
  // controls they replace; multi keeps MultiSelect's sans trigger.
  const triggerClass =
    listboxTriggerBaseClass +
    (multi === null ? 'font-mono ' : '') +
    (error ? 'bg-negative-bg border-negative ring-1 ring-negative ' : '') +
    (className ?? '')

  return (
    <div ref={wrapperRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        id={id}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        aria-disabled={disabled || undefined}
        aria-activedescendant={open && !isMobile && highlightedIndex >= 0 ? optionId(highlightedIndex) : undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openPanel())}
        onKeyDown={handleTriggerKeyDown}
        className={triggerClass}
      >
        <span className={hasSelection ? 'truncate' : 'truncate text-text-muted'}>{triggerNode}</span>
        {multi !== null ? (
          <span className="flex items-center gap-1 shrink-0">
            {multi.values.length > 1 && (
              <span className="min-w-[16px] h-4 px-1 rounded-sm bg-primary text-white text-[10px] font-mono inline-flex items-center justify-center">
                {multi.values.length}
              </span>
            )}
            <ChevronDown
              size={12}
              className={'text-text-muted transition-transform ' + (open ? 'rotate-180' : '')}
            />
          </span>
        ) : (
          <ChevronDown
            size={12}
            className={'text-text-muted shrink-0 transition-transform ' + (open ? 'rotate-180' : '')}
          />
        )}
      </button>

      {/* Mobile panel: bottom sheet of 44px rows under the group headings.
          Rendered whenever mobile (not gated on `open`) so BottomSheet can
          play its exit animation. */}
      {isMobile && (
        <BottomSheet
          open={open}
          onClose={() => closePanel(true)}
          aria-labelledby={sheetTitleId}
          header={
            <>
              <h2 id={sheetTitleId} className="px-4 pt-1 pb-4 text-base font-semibold text-text">
                {resolvedSheetTitle ?? t('currencyPicker.defaultSheetLabel')}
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
          <div ref={sheetListRef} role="listbox" aria-multiselectable={multi !== null ? true : undefined} className="pb-1">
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
                      secondary={item.opt.secondary}
                      selected={isSelected(item.opt.value)}
                      onClick={() => activateIndex(item.index)}
                    />
                  ))}
                </Fragment>
              ))
            )}
            {/* The add-currency pseudo-option, under a divider so it reads
                as an action, not a currency row: role="option" +
                aria-selected={false} (an action is never the selected
                value), activation fires onAdd and closes. */}
            {addActionIndex >= 0 && addActionLabel !== null && (
              <Fragment>
                <div className="h-px bg-border my-1 mx-2" aria-hidden="true" />
                <SheetOptionRow
                  label={addActionLabel}
                  leading={<Plus size={16} className="text-text-muted shrink-0" />}
                  selected={false}
                  onClick={() => activateIndex(addActionIndex)}
                />
              </Fragment>
            )}
          </div>
        </BottomSheet>
      )}

      {/* Desktop panel: portaled dropdown with keyboard nav + type-ahead,
          group headings and dividers between the groups (both aria-hidden -
          the rows carry the names, the heading carries the group). z-popover
          paints over the sticky bands the panel opens across; option ids
          keep aria-activedescendant working across the portal. */}
      {open && !isMobile && floatingPanelStyle && (
        createPortal(
          <div
            ref={panelRef}
            role="listbox"
            aria-multiselectable={multi !== null ? true : undefined}
            aria-label={resolvedSheetTitle ?? t('currencyPicker.defaultSheetLabel')}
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
                      secondary={item.opt.secondary}
                      selected={isSelected(item.opt.value)}
                      highlighted={item.index === highlightedIndex}
                      onClick={() => activateIndex(item.index)}
                    />
                  ))}
                </Fragment>
              ))
            )}
            {/* The add-currency pseudo-option, under a divider: the hook's
                option id keeps aria-activedescendant working, activation
                fires onAdd and closes. */}
            {addActionIndex >= 0 && addActionLabel !== null && (
              <Fragment>
                <div className="h-px bg-border my-1 mx-2" aria-hidden="true" />
                <DropdownOptionRow
                  id={optionId(addActionIndex)}
                  label={addActionLabel}
                  leading={<Plus size={12} className="text-text-muted shrink-0" />}
                  selected={false}
                  highlighted={addActionIndex === highlightedIndex}
                  onClick={() => activateIndex(addActionIndex)}
                />
              </Fragment>
            )}
          </div>,
          document.body,
        )
      )}

      {error && (
        <div className="mt-1 flex items-center gap-1 text-[11px] text-negative font-medium">
          <AlertCircle size={12} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </div>
  )
}
