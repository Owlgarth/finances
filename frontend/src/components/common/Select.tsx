import type { ReactNode } from 'react'
import { AlertCircle, ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { triggerLabelText, useListboxPanel } from '../../hooks/useListboxPanel'
import BottomSheet from './BottomSheet'
import {
  DropdownOptionRow,
  EmptyOptions,
  PanelSearchInput,
  SheetOptionRow,
  listboxPanelClass,
  listboxTriggerBaseClass,
} from './listboxParts'

export interface SelectOption<T extends string | number> {
  value: T
  label: ReactNode
  /** A second value on the right of the label (a balance, a currency code). */
  secondary?: ReactNode
  /** Glyph before the label (a record's icon); nothing renders when absent. */
  leading?: ReactNode
}

export interface SelectProps<T extends string | number> {
  /** Currently selected value (controlled). `null` = nothing selected → shows placeholder. */
  value: T | null
  /** Called with the newly chosen option's `value`. */
  onChange: (value: T) => void
  /** The option list. */
  options: SelectOption<T>[]
  /** Muted text shown on the trigger when `value` is `null` (e.g. "Select category"). */
  placeholder?: string
  /** Title of the phone sheet. Defaults to `aria-label`, then the trigger's `<label htmlFor>` text, then `placeholder`, then the namespace default. */
  sheetTitle?: string
  /** Accessible label; required when no visible `<label htmlFor>` is associated. */
  'aria-label'?: string
  /** Ids of elements that describe the trigger, read after its label. */
  'aria-describedby'?: string
  /** Associates a visible `<label htmlFor={id}>` with the trigger button. */
  id?: string
  /** Disable the trigger (e.g. category select before a period is chosen). */
  disabled?: boolean
  /** Render the trigger value in JetBrains Mono (currency codes, IDs, page sizes). */
  mono?: boolean
  /** Show the inline search input in the panel. It also shows by itself above 8 options. */
  searchable?: boolean
  /** Error message. Applies the §4 error treatment to the trigger + renders the message below. */
  error?: string
  /** Width/layout pass-through. The base carries no width: pass `w-full` for
   *  form-grid triggers or a pin (`w-24`) - the trigger then carries exactly
   *  one width class, so pins apply. Do NOT use to override tokens. */
  className?: string
}

export default function Select<T extends string | number>({
  value,
  onChange,
  options,
  placeholder,
  sheetTitle,
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedBy,
  id,
  disabled = false,
  mono = false,
  searchable = false,
  error,
  className,
}: SelectProps<T>) {
  // Adaptive variant: shared trigger/state, panel presentation
  // switches - anchored dropdown on desktop, bottom sheet on mobile. All panel
  // state lives in useListboxPanel above the variant branches, so a resize
  // mid-open loses nothing.
  const { isMobile } = useBreakpoint()
  const { t } = useTranslation('common')

  // The search pays for itself once a list stops scanning at a glance; the
  // prop is the way to ask for it on a shorter one.
  const showSearch = searchable || options.length > 8

  const selectedIndex = options.findIndex((opt) => opt.value === value)
  const selectedLabel =
    selectedIndex >= 0 ? options[selectedIndex].label : (placeholder ?? '\u00A0')

  // `selectIndex` below is a hoisted function declaration, so referencing it
  // here is safe: it is only invoked from event handlers after render, by which
  // time the hook returns its body closes over are initialized (no TDZ at call
  // time).
  const {
    open,
    setOpen,
    highlightedIndex,
    searchQuery,
    filteredOptions,
    wrapperRef,
    triggerRef,
    sheetListRef,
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
    searchable: showSearch,
    disabled,
    isMobile,
    initialHighlightIndex: selectedIndex >= 0 ? selectedIndex : 0,
    onActivate: selectIndex,
    getSheetTitle: resolveSheetTitle,
  })

  // Pick the highlighted option and close.
  function selectIndex(i: number) {
    const opt = filteredOptions[i]
    if (!opt) return
    onChange(opt.value)
    closePanel(true)
  }

  // The sheet's title, read when the panel opens. The label lookup reads the
  // DOM, so it runs in the handler the hook calls at the open edge, never in
  // render. An explicit title wins, then the trigger's accessible name, then
  // its visible label, then the placeholder; the hook stores the result.
  function resolveSheetTitle(): string | undefined {
    if (sheetTitle) return sheetTitle
    if (ariaLabel) return ariaLabel
    const labelText = triggerLabelText(triggerRef.current)
    if (labelText) return labelText
    return placeholder || undefined
  }

  const triggerClass =
    listboxTriggerBaseClass +
    (mono ? 'font-mono ' : '') +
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
        aria-describedby={ariaDescribedBy}
        aria-disabled={disabled || undefined}
        aria-activedescendant={open && !isMobile && highlightedIndex >= 0 ? optionId(highlightedIndex) : undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openPanel())}
        onKeyDown={handleTriggerKeyDown}
        className={triggerClass}
      >
        <span className={value == null ? 'truncate text-text-muted' : 'truncate'}>
          {selectedLabel}
        </span>
        <ChevronDown
          size={12}
          className={'text-text-muted shrink-0 transition-transform ' + (open ? 'rotate-180' : '')}
        />
      </button>

      {/* Mobile panel: bottom sheet of 44px option rows. Rendered whenever mobile
          (not gated on `open`) so BottomSheet can play its exit animation. */}
      {isMobile && (
        <BottomSheet
          open={open}
          onClose={() => closePanel(true)}
          aria-labelledby={sheetTitleId}
          header={
            <>
              <h2 id={sheetTitleId} className="px-4 pt-1 pb-4 text-base font-semibold text-text">
                {resolvedSheetTitle ?? t('select.defaultSheetLabel')}
              </h2>
              {showSearch && (
                <PanelSearchInput
                  value={searchQuery}
                  onChange={(v) => handleSearchChange(v, false)}
                  onKeyDown={handleSearchKeyDown}
                  variant="sheet"
                />
              )}
            </>
          }
        >

          <div ref={sheetListRef} role="listbox" className="pb-1">
            {filteredOptions.length === 0 ? (
              <EmptyOptions variant="sheet" />
            ) : (
              filteredOptions.map((opt, i) => (
                <SheetOptionRow
                  key={`${String(opt.value)}-${i}`}
                  label={opt.label}
                  secondary={opt.secondary}
                  leading={opt.leading}
                  selected={opt.value === value}
                  mono={mono}
                  onClick={() => selectIndex(i)}
                />
              ))
            )}
          </div>
        </BottomSheet>
      )}

      {/* Desktop panel: anchored dropdown with keyboard nav + type-ahead. */}
      {open && !isMobile && (
        <div role="listbox" className={listboxPanelClass}>
          {showSearch && (
            <PanelSearchInput
              value={searchQuery}
              onChange={(v) => handleSearchChange(v, true)}
              onKeyDown={handleSearchKeyDown}
              variant="dropdown"
            />
          )}

          {filteredOptions.length === 0 ? (
            <EmptyOptions variant="dropdown" />
          ) : (
            filteredOptions.map((opt, i) => (
              <DropdownOptionRow
                key={`${String(opt.value)}-${i}`}
                id={optionId(i)}
                label={opt.label}
                secondary={opt.secondary}
                leading={opt.leading}
                selected={opt.value === value}
                highlighted={i === highlightedIndex}
                onClick={() => selectIndex(i)}
              />
            ))
          )}
        </div>
      )}

      {/* The error row renders only when an error exists, so an errorless
          Select (the toolbar sort, most call sites) ends at the trigger and
          aligns with its row neighbors. The cost: an error appearing late
          (a failed submit) shifts the content below this Select down by the
          row's height - deliberate, not a slot to re-add. */}
      {error && (
        <div role="alert" className="mt-1 flex items-center gap-1 text-[11px] text-negative font-medium">
          <AlertCircle size={12} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </div>
  )
}
