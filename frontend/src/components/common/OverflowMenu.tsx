import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MoreHorizontal } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { ActionSheetAction } from './ActionSheet'
import { controlHeightClass } from './formStyles'
import { listboxPanelClass } from './listboxParts'

// PageHeader's back-button register plus a border: an icon-only header
// button. Icon-only affordances need the coarse WIDTH floor beside
// controlHeightClass - the height constant sets no width, and the height
// half alone leaves a narrow tap target on coarse pointers.
export const OVERFLOW_TRIGGER_CLASS =
  'shrink-0 flex items-center justify-center rounded-sm bg-surface border border-border text-text-muted hover:text-text hover:bg-surface-hover ' +
  'transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ' +
  `${controlHeightClass} min-w-8 pointer-coarse:min-w-[44px]`

// Menu-row twin of the filter bar's private menuRowClass (which keeps its
// own copy; this module is the shared piece). Diverges in one way: no color
// class in the base, so a destructive row selects text-negative-text without
// fighting a text-text append (Tailwind v4 emits utilities alphabetically,
// so .text-text would out-cascade .text-negative-text; the touch ActionSheet
// resolves the same pair with a ternary).
const MENU_ROW_CLASS =
  'w-full flex items-center gap-2.5 px-3 text-left text-[13px] ' +
  `hover:bg-surface-hover transition-colors ${controlHeightClass} ` +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ' +
  'disabled:opacity-50 disabled:cursor-not-allowed'

interface OverflowMenuProps {
  label: string
  actions: ActionSheetAction[]
  /** Render the open panel beside the trigger at fixed viewport coordinates
   *  (through a portal) instead of anchored inside the trigger's box. For
   *  triggers inside clipping containers - a table cell with overflow-hidden,
   *  a horizontally scrolling wrapper - where the anchored panel would be cut
   *  off. Any scroll while open closes the menu, so the fixed coordinates can
   *  never drift from their anchor. */
  floating?: boolean
  /** Replaces the default trigger register for compact hosts - a calendar
   *  chip's kebab, a day cell's "+" - whose size the host slot owns. Must
   *  carry the whole register the default provides (hover tone, focus ring,
   *  and `.touch-hit` when the host drops the height floor). */
  triggerClassName?: string
  /** Trigger glyph. Defaults to the overflow dots; a menu that opens an
   *  add affordance renders a plus instead. */
  icon?: LucideIcon
}

/** Fine-pointer anchored overflow menu (header buttons and list rows):
 *  the filter bar's anchored menu pattern - relative anchor, listbox panel class with the z-popover
 *  append (paints over sticky in-flow content), outside mousedown plus
 *  consumed-Escape dismissal reading the close through a latest-ref, and
 *  focus returned to the trigger only when the mousedown landed on
 *  nothing focusable. Rows close the menu before running (the touch
 *  ActionSheet's close-then-run chaining, so an action can safely open a
 *  modal or confirm dialog). */
export default function OverflowMenu({ label, actions, floating = false, triggerClassName, icon }: OverflowMenuProps) {
  const [open, setOpen] = useState(false)
  // The blessed registry-lookup shape (REGISTRY[key] || Fallback): a prop
  // component with a default, never a resolver call - the render-time
  // component rule reads a call-assigned identifier as a component created
  // during render.
  const TriggerIcon = icon ?? MoreHorizontal
  const anchorRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  // The floating panel's viewport offset, captured from the trigger at the
  // click that opens the menu (an event handler, so no render-time reads of
  // layout). Null keeps the portal from rendering before the first open.
  const [panelOffset, setPanelOffset] = useState<{ top: number; right: number } | null>(null)
  // In floating mode the panel portals to document.body - outside the
  // anchor - so the outside-mousedown dismissal must count it as "inside".
  const panelRef = useRef<HTMLDivElement>(null)

  const closePopover = (refocus = true) => {
    setOpen(false)
    // Deferred past the mousedown default action: a focus call issued
    // inside a mousedown listener is clobbered by the browser's own focus
    // move, so the return focus lands one macrotask later.
    if (refocus) setTimeout(() => triggerRef.current?.focus(), 0)
  }

  // Dismissal listeners fire the CURRENT close path through a latest-ref:
  // a mount-time closure would refocus the trigger of a menu already
  // closed by another path.
  const closeRef = useRef(closePopover)
  useEffect(() => {
    closeRef.current = closePopover
  })

  useEffect(() => {
    if (!open) return
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (anchorRef.current?.contains(target) || panelRef.current?.contains(target)) return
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

  // The floating panel's coordinates are viewport-fixed, so any scroll
  // would leave it stranded away from its trigger. Close instead - the
  // capture-phase window listener also sees scrolls of inner containers
  // (the ledger's horizontal scroller), which do not bubble.
  useEffect(() => {
    if (!open || !floating) return
    const closeOnScroll = () => closeRef.current()
    window.addEventListener('scroll', closeOnScroll, true)
    return () => window.removeEventListener('scroll', closeOnScroll, true)
  }, [open, floating])

  const openMenu = () => {
    if (floating) {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (rect) setPanelOffset({ top: rect.bottom, right: window.innerWidth - rect.right })
    }
    setOpen((o) => !o)
  }

  const menuRows = actions.map((action) => (
    <button
      key={action.label}
      type="button"
      role="menuitem"
      disabled={action.disabled}
      onClick={() => {
        setOpen(false)
        action.onSelect()
      }}
      className={`${MENU_ROW_CLASS} ${action.destructive ? 'text-negative-text' : 'text-text'}`}
    >
      {action.icon && <action.icon size={14} strokeWidth={1.5} className="text-text-muted shrink-0" aria-hidden="true" />}
      <span className="truncate">{action.label}</span>
    </button>
  ))

  return (
    <div ref={anchorRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={openMenu}
        className={triggerClassName ?? OVERFLOW_TRIGGER_CLASS}
      >
        <TriggerIcon size={16} strokeWidth={1.5} aria-hidden="true" />
      </button>
      {open && !floating && (
        // Same z-popover append as the filter bar's menus - the panel
        // overlays the sticky bands it may open over.
        <div role="menu" aria-label={label} className={`${listboxPanelClass} z-popover right-0 py-1`}>
          {menuRows}
        </div>
      )}
      {open && floating && panelOffset && (
        // Fixed coordinates beside the trigger, portaled to the body so no
        // ancestor's overflow clipping cuts the panel. Inline position and
        // minWidth win over the panel class's absolute anchor and its
        // min-w-full (which, at fixed, would resolve against the viewport).
        createPortal(
          <div
            ref={panelRef}
            role="menu"
            aria-label={label}
            className={`${listboxPanelClass} z-popover py-1`}
            style={{ position: 'fixed', top: panelOffset.top + 4, right: panelOffset.right, minWidth: 0 }}
          >
            {menuRows}
          </div>,
          document.body,
        )
      )}
    </div>
  )
}
