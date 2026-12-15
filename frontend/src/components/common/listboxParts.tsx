import type { KeyboardEvent, ReactNode } from 'react'
import { Check } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { controlHeightClass } from './formStyles'

// Shared listbox trigger styling for Select and MultiSelect (§4 form controls),
// in the spirit of formStyles.ts: the base is identical; Select appends its
// mono/error variants and the caller's className, MultiSelect only the className.
// The base deliberately carries NO width class: width is the caller's. In the
// compiled sheet Tailwind emits the full-width utility AFTER every numeric
// .w-NN (width-scale order; verified via rule offsets in dist/assets/*.css),
// so a full-width base out-cascaded any pinned caller width on the same
// trigger and the pass-through contract was inert. Callers pass full width
// for form-grid triggers (the common case) or a pin (w-20, w-32, w-48...) -
// exactly one width class.
export const listboxTriggerBaseClass =
  'flex items-center justify-between ' +
  'bg-surface border border-border rounded-none px-2 py-1.5 ' +
  `${controlHeightClass} ` +
  'text-xs text-text text-left ' +
  'hover:bg-surface-hover ' +
  'focus:border-border-focus focus:outline-hidden focus:ring-1 focus:ring-border-focus ' +
  'transition-colors disabled:opacity-50 disabled:cursor-not-allowed '

// Anchored desktop panel container. The popover tier, not the dropdown
// tier: these panels open across sticky in-flow chrome - the toolbar sort
// Select opens over the ledger's sticky thead - and any band a sticky
// element covers would eat the panel's clicks at the dropdown tier
// (below sticky, the TH wins the paint). w-max fits the panel to the
// widest option row (rows are w-full buttons with nowrap spans, so the
// widest natural label drives the max-content width) so no label
// truncates; min-w-full floors the panel at the trigger width, so a
// dropdown can only grow past its trigger, never render narrower than it;
// the viewport cap keeps a very wide option list from spilling past the
// screen when the trigger sits near its right edge (rows truncate under
// the cap - the floating placement's side-aware inline maxWidth is the
// fuller treatment for that case).
export const listboxPanelClass =
  'absolute z-popover mt-1 w-max min-w-full max-w-[calc(100vw_-_1rem)] ' +
  'bg-surface border border-border rounded-sm ' +
  'max-h-[280px] overflow-y-auto' // thin scrollbars applied globally (index.css)

// Floating desktop panel container: the anchored treatment for a panel
// body-portaled at fixed viewport coordinates (the hook's
// captureFloatingPlacement), minus the trigger-gap margin. The hook's
// fixed `top` already places the panel 4px below the trigger, and `top`
// offsets the margin box, so the anchored class's mt-1 would land the
// border box 8px out AND push the clamped panel 4px past the viewport
// edge whenever its max-height fills the space below. Same popover tier
// as the anchored class: a floating panel crosses sticky bands by
// construction. Width placement is the hook's inline style entirely:
// minWidth floors the panel at the trigger (the class's min-w-full would
// resolve against the viewport at position: fixed) and maxWidth caps it
// at the room on the side it opened toward, so this class carries no
// width utilities.
export const floatingListboxPanelClass =
  'absolute z-popover w-max min-w-full ' +
  'bg-surface border border-border rounded-sm ' +
  'max-h-[280px] overflow-y-auto' // thin scrollbars applied globally (index.css)

interface PanelSearchInputProps {
  value: string
  onChange: (value: string) => void
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void
  /** 'sheet' = the input in the mobile sheet's pinned header band; 'dropdown' = desktop panel top. */
  variant: 'sheet' | 'dropdown'
}

/**
 * The panel search input. `aria-label` covers BOTH variants — the desktop copy
 * was missing it in both components (fixed once, here).
 */
export function PanelSearchInput({ value, onChange, onKeyDown, variant }: PanelSearchInputProps) {
  const { t } = useTranslation('common')
  return (
    // The sheet variant sits in the sheet's pinned header band, which already
    // provides the sticky positioning and the background, so it brings neither.
    // It does bring the shared control height: the touch floor applies to it
    // like to every other control. Its bottom padding matches the title's, so
    // the input sits 16px under the title and 16px above the hairline.
    <div className={variant === 'sheet' ? 'px-4 pb-4' : 'px-2 pb-1'}>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={t('listbox.searchPlaceholder')}
        aria-label={t('listbox.searchLabel')}
        className={
          'w-full bg-background border border-border rounded-none px-2 py-1.5 text-xs font-mono text-text focus:border-border-focus focus:outline-hidden placeholder:text-text-muted/50 ' +
          (variant === 'sheet' ? controlHeightClass : '')
        }
      />
    </div>
  )
}

// A second value on the right of an option label (a balance, a currency code):
// right-aligned mono so figures line up down the list, never shrinking or
// wrapping, so the label truncates first.
const optionSecondaryClass = 'ml-auto shrink-0 pl-3 font-mono text-xs font-normal tabular-nums whitespace-nowrap '

interface SheetOptionRowProps {
  label: ReactNode
  /** A second value on the right of the label (a balance, a currency code). */
  secondary?: ReactNode
  /** Glyph before the label (a record's icon); nothing renders when absent. */
  leading?: ReactNode
  selected: boolean
  /** Select renders mobile rows in JetBrains Mono (currency codes, IDs). */
  mono?: boolean
  onClick: () => void
}

/** 44px touch row inside the mobile BottomSheet listbox. */
export function SheetOptionRow({ label, secondary, leading, selected, mono = false, onClick }: SheetOptionRowProps) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={onClick}
      className={
        'w-full min-h-[44px] px-4 flex items-center gap-3 text-left text-sm text-text transition-colors active:bg-surface-hover ' +
        (selected ? 'font-medium bg-surface-muted ' : '') +
        (mono ? 'font-mono ' : '')
      }
    >
      {selected ? (
        <Check size={16} className="text-primary shrink-0" />
      ) : (
        <span className="w-4 shrink-0" />
      )}
      {leading}
      <span className="truncate">{label}</span>
      {secondary != null && (
        // font-normal holds against a selected row's font-medium. The colour
        // is the row's own (muted while unselected); a caller that wraps its
        // value in a colour class (text-negative for a negative amount) wins
        // over it.
        <span className={optionSecondaryClass + (selected ? 'text-text' : 'text-text-muted')}>{secondary}</span>
      )}
    </button>
  )
}

interface DropdownOptionRowProps {
  /** aria-activedescendant target id from the hook's `optionId(i)`. */
  id: string
  label: ReactNode
  /** A second value on the right of the label (a balance, a currency code). */
  secondary?: ReactNode
  /** Glyph before the label (a record's icon); nothing renders when absent. */
  leading?: ReactNode
  selected: boolean
  highlighted: boolean
  onClick: () => void
}

/** Compact desktop dropdown row. */
export function DropdownOptionRow({ id, label, secondary, leading, selected, highlighted, onClick }: DropdownOptionRowProps) {
  return (
    <button
      type="button"
      role="option"
      id={id}
      aria-selected={selected}
      tabIndex={-1}
      onClick={onClick}
      className={
        'w-full flex items-center gap-2 px-2 h-8 text-left text-xs transition-colors ' +
        (selected
          ? 'text-text font-medium bg-surface-muted '
          : highlighted
            ? 'text-text bg-surface-hover '
            : 'text-text hover:bg-surface-hover ')
      }
    >
      {selected ? (
        <Check size={12} className="text-primary shrink-0" />
      ) : (
        <span className="w-3 shrink-0" />
      )}
      {leading}
      <span className="truncate">{label}</span>
      {secondary != null && (
        <span className={optionSecondaryClass + (selected ? 'text-text' : 'text-text-muted')}>{secondary}</span>
      )}
    </button>
  )
}

/** "No options" empty state for either panel variant. */
export function EmptyOptions({ variant }: { variant: 'sheet' | 'dropdown' }) {
  const { t } = useTranslation('common')
  return (
    <div
      className={
        variant === 'sheet'
          ? 'px-4 py-3 text-sm text-text-muted'
          : 'px-2 py-1.5 text-xs text-text-muted'
      }
    >
      {t('listbox.noOptions')}
    </div>
  )
}
