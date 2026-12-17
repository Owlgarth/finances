// The chart settings menu: the gear a chart card can carry, hosting the
// option groups its widget declares (range, currency, comparison, the
// widget's own choices). A choice applies the moment it is tapped and the
// menu stays open - the menu holds no draft, the write-back lands through
// the host's chart settings. Adaptive like Select: an anchored panel on
// desktop, a bottom sheet on phones, both fed by the same groups; the
// only state is the open flag, so a resize mid-open loses nothing.
import { useEffect, useId, useRef, useState } from 'react'
import { Check, Settings2 } from 'lucide-react'
import BottomSheet from '../common/BottomSheet'
import { iconButtonClass } from '../common/formStyles'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import type { ChartSettingsChange } from '../../types'

export interface ChartSettingsOption {
  value: string | number
  label: string
}

export interface ChartSettingsGroup {
  /** The group's stable key - the WidgetChartSettings field it writes
   *  ('range', 'currency', 'compare', ...); also the React key. */
  key: string
  label: string
  /** The value on display: the stored one, or the built-in default when
   *  nothing is stored. Usually one of the options, so its row checks -
   *  a stale stored code that matches no option checks no row at all. */
  value: string | number
  /** The option that resets the field: choosing it writes null (no
   *  preference - the widget follows its built-in again). */
  defaultOption: string | number
  options: ChartSettingsOption[]
  /** The complete chart-settings change a choice writes. The group's
   *  builder owns the typing (the menu only sees string | number
   *  choices); the default option arrives here as null - clear the
   *  field. */
  changeFor: (value: string | number | null) => ChartSettingsChange
}

interface ChartSettingsMenuProps {
  /** The gear's accessible name and title. */
  label: string
  /** The sheet's header line: the chart's own title. */
  title: string
  groups: ChartSettingsGroup[]
  /** Persists one group's chosen change through the host's chart
   *  settings. */
  onChange: (change: ChartSettingsChange) => void
}

// Anchored desktop panel: bespoke rather than the shared listbox panel
// class - several choice groups need a taller scroll cap than one option
// list, and a hand-written class avoids fighting the shared one's
// max-height in compiled-sheet order.
const SETTINGS_PANEL_CLASS =
  'absolute z-popover right-0 mt-1 w-max min-w-[12rem] max-w-[calc(100vw-3rem)] ' +
  'max-h-[min(480px,calc(100dvh-12rem))] overflow-y-auto ' +
  'bg-surface border border-border rounded-sm py-1'

// Group label rows: the sheet carries the ActionSheet title register
// (11px, medium), the panel the caption register of the card's own
// figures (10px mono, uppercase).
const SHEET_GROUP_LABEL_CLASS = 'px-4 pt-3 pb-1 text-[11px] font-medium uppercase tracking-wider text-text-muted'
const PANEL_GROUP_LABEL_CLASS = 'px-3 pt-2 pb-1 text-[10px] font-mono uppercase tracking-wider text-text-muted'

// Option rows, checked state appended: the menu-typography contract (13px
// text on the sheet, 12px in the compact panel), full-width rows, and the
// selected row marked by the check + a muted background.
const SHEET_ROW_CLASS =
  'w-full min-h-[44px] px-4 flex items-center gap-3 text-left text-sm text-text transition-colors active:bg-surface-hover'
const PANEL_ROW_CLASS = 'w-full h-8 px-3 flex items-center gap-2 text-left text-xs text-text transition-colors hover:bg-surface-hover'

export default function ChartSettingsMenu({ label, title, groups, onChange }: ChartSettingsMenuProps) {
  const { isMobile } = useBreakpoint()
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const sheetTitleId = useId()

  const closeMenu = (refocus = true) => {
    setOpen(false)
    // The sheet's overlay machinery returns focus on its own; only the
    // plain desktop panel needs the manual return, deferred past the
    // mousedown that dismissed it (the browser's own focus move would
    // clobber an immediate call).
    if (refocus) setTimeout(() => triggerRef.current?.focus(), 0)
  }
  // Dismissal listeners fire the CURRENT close path through a latest-ref:
  // a mount-time closure would refocus the trigger of a menu already
  // closed by another path.
  const closeRef = useRef(closeMenu)
  useEffect(() => {
    closeRef.current = closeMenu
  })

  // Desktop dismissal only - the sheet sits on the overlay stack and owns
  // its own Escape and scrim paths.
  useEffect(() => {
    if (!open || isMobile) return
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (anchorRef.current?.contains(target) || panelRef.current?.contains(target)) return
      // A mousedown landing on a focusable element moves focus there
      // through the browser's own default action - never steal it.
      const el = e.target as HTMLElement | null
      const focusable = el && el.closest('button, a, input, select, textarea, [tabindex]:not([tabindex="-1"])')
      closeRef.current(!focusable)
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Consumed Escape: nothing beneath this menu reacts to the press.
      e.preventDefault()
      e.stopPropagation()
      closeRef.current()
    }
    document.addEventListener('mousedown', handleMouseDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleMouseDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open, isMobile])

  // The default option maps to null before the change is built - clear
  // the field, so the widget follows its built-in again.
  const choose = (group: ChartSettingsGroup, value: string | number) => {
    onChange(group.changeFor(value === group.defaultOption ? null : value))
  }

  return (
    <div ref={anchorRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={label}
        title={label}
        aria-expanded={open}
        className={iconButtonClass}
      >
        <Settings2 size={13} strokeWidth={1.5} aria-hidden="true" />
      </button>

      {/* Desktop panel: anchored under the gear, open over the chart
          body; rendered only while open (no exit animation to play). */}
      {open && !isMobile && (
        <div ref={panelRef} className={SETTINGS_PANEL_CLASS}>
          {groups.map((group) => (
            <div key={group.key} role="radiogroup" aria-label={group.label}>
              <div className={PANEL_GROUP_LABEL_CLASS}>{group.label}</div>
              {group.options.map((option) => {
                const checked = option.value === group.value
                return (
                  <button
                    key={String(option.value)}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    onClick={() => choose(group, option.value)}
                    className={PANEL_ROW_CLASS + (checked ? ' font-medium bg-surface-muted' : '')}
                  >
                    {checked ? (
                      <Check size={12} className="text-primary shrink-0" aria-hidden="true" />
                    ) : (
                      <span className="w-3 shrink-0" aria-hidden="true" />
                    )}
                    <span className="truncate">{option.label}</span>
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      )}

      {/* Phone sheet: rendered whenever mobile (not gated on open) so
          BottomSheet can play its exit animation. A pick keeps the sheet
          open - several choices in a row are the normal flow. */}
      {isMobile && (
        <BottomSheet open={open} onClose={() => closeMenu(false)} aria-labelledby={sheetTitleId}>
          <h2 id={sheetTitleId} className="px-4 pt-1 pb-4 text-base font-semibold text-text">
            {title}
          </h2>
          <div className="pb-2">
            {groups.map((group) => (
              <div key={group.key} role="radiogroup" aria-label={group.label}>
                <div className={SHEET_GROUP_LABEL_CLASS}>{group.label}</div>
                {group.options.map((option) => {
                  const checked = option.value === group.value
                  return (
                    <button
                      key={String(option.value)}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      onClick={() => choose(group, option.value)}
                      className={SHEET_ROW_CLASS + (checked ? ' font-medium bg-surface-muted' : '')}
                    >
                      {checked ? (
                        <Check size={16} className="text-primary shrink-0" aria-hidden="true" />
                      ) : (
                        <span className="w-4 shrink-0" aria-hidden="true" />
                      )}
                      <span className="truncate">{option.label}</span>
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        </BottomSheet>
      )}
    </div>
  )
}
