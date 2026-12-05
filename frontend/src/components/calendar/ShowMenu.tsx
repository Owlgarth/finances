import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown } from 'lucide-react'
import { controlHeightClass, secondaryButtonClass } from '../common/formStyles'
import { listboxPanelClass } from '../common/listboxParts'
import type { CalendarLayerValue } from '../../types'

// The four layers in their canonical order (the same vocabulary the
// `show=` param, the saved view and the endpoint all speak) - the menu's
// row order and the written CSV's order both follow it.
const LAYERS: readonly CalendarLayerValue[] = ['transactions', 'transfers', 'planned', 'forecast']

// Desktop menu rows: the filter-bar menu register (13px text, full height
// floor) with a checkmark slot. A toggle never closes its menu - checking
// boxes is not picking an action.
const MENU_ROW_CLASS =
  'w-full flex items-center gap-2.5 px-3 text-left text-[13px] text-text ' +
  `hover:bg-surface-hover transition-colors ${controlHeightClass} ` +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

// Sheet rows: the filter sheet's row register - full-width 44px rows, no
// hover tint on a touch surface (active: instead).
const SHEET_ROW_CLASS =
  'w-full min-h-[44px] px-4 flex items-center gap-3 text-left text-sm text-text ' +
  'transition-colors active:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

interface ShowMenuProps {
  /** 'menu' renders the trigger plus its popover (the page header, 640px
   *  and up); 'sheet' renders the bare rows (the phone filter sheet's
   *  Show section hosts them). Same checkboxes, two registers. */
  variant: 'menu' | 'sheet'
  /** The layers currently on screen - the checkboxes read them. */
  layers: CalendarLayerValue[]
  /** Full new layer set after every toggle, in canonical order. */
  onToggle: (next: CalendarLayerValue[]) => void
}

/** The calendar's Show menu: a checkbox for each entry layer
 *  (Transactions, Transfers, Planned, Forecast). The state lives in the
 *  URL (`show=`) through the host's onToggle - this component only
 *  renders the boxes. */
export default function ShowMenu({ variant, layers, onToggle }: ShowMenuProps) {
  const { t } = useTranslation('calendar')

  const selected = new Set(layers)
  const toggle = (layer: CalendarLayerValue) => {
    if (selected.has(layer)) selected.delete(layer)
    else selected.add(layer)
    onToggle(LAYERS.filter((l) => selected.has(l)))
  }

  const label = t('showMenu')
  const menu = variant === 'menu'
  // Hoisted so no literal comparison sits inside the JSX (the
  // literal-string lint flags it there).
  const sheetVariant = variant === 'sheet'

  const rows = LAYERS.map((layer) => {
    const checked = selected.has(layer)
    return (
      <button
        key={layer}
        type="button"
        role={menu ? 'menuitemcheckbox' : 'checkbox'}
        aria-checked={checked}
        onClick={() => toggle(layer)}
        className={menu ? MENU_ROW_CLASS : SHEET_ROW_CLASS}
      >
        {checked ? (
          <Check size={12} className="text-primary shrink-0" aria-hidden="true" />
        ) : (
          <span className="w-3 shrink-0" aria-hidden="true" />
        )}
        <span className="min-w-0 flex-1 truncate">{t(`layers.${layer}`)}</span>
      </button>
    )
  })

  // The desktop half is a self-managed popover (the overflow-menu
  // machinery): outside mousedown and consumed Escape dismiss it, focus
  // returns to the trigger through a latest-ref (a mount-time closure
  // would refocus a menu already swapped away). The sheet half needs none
  // of it - the sheet owns dismissal - but hooks must not branch, so the
  // listeners simply never fire there (open stays false).
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const closePopover = (refocus = true) => {
    setOpen(false)
    // Deferred past the mousedown default action: a focus call issued
    // inside a mousedown listener is clobbered by the browser's own focus
    // move, so the return focus lands one macrotask later.
    if (refocus) setTimeout(() => triggerRef.current?.focus(), 0)
  }
  const closeRef = useRef(closePopover)
  useEffect(() => {
    closeRef.current = closePopover
  })

  useEffect(() => {
    if (!open) return
    const handleMouseDown = (e: MouseEvent) => {
      if (anchorRef.current?.contains(e.target as Node)) return
      // A mousedown landing on a focusable element moves focus there
      // through the browser's own default action - never steal it.
      // Anything else dismisses the menu and hands focus back to its
      // trigger.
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
  }, [open])

  if (sheetVariant) return <>{rows}</>

  return (
    <div ref={anchorRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={secondaryButtonClass}
      >
        {label}
        <ChevronDown
          size={12}
          className={`inline ml-1 transition-transform ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>
      {open && (
        // Same z-popover append as the filter bar's menus - the panel
        // overlays the sticky bands it may open over.
        <div role="menu" aria-label={label} className={`${listboxPanelClass} z-popover right-0 py-1`}>
          {rows}
        </div>
      )}
    </div>
  )
}
