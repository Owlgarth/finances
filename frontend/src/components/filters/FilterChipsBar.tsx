import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Plus } from 'lucide-react'
import AppliedFilters, { type AppliedFilterChip } from '../common/AppliedFilters'
import { controlHeightClass, secondaryButtonClass } from '../common/formStyles'
import { listboxPanelClass } from '../common/listboxParts'
import SaveViewMenu, { type SaveViewMenuSpec } from '../bookmarks/SaveViewMenu'
import type { FilterDef } from '../../utils/listFilters'

/**
 * Editor-popover panel. Same anchor/border/bg idiom as the shared
 * listbox panel class, but sized for a filter editor body instead of a
 * listbox: the range calendar's editor is far taller than a listbox's
 * 280px cap, and a bare fit-to-content width would let the presets row
 * drive the panel width - so the width floors at the range calendar's
 * natural span and caps at the viewport, and long content wraps instead
 * of widening. z sits one tier ABOVE the listbox's dropdown (popover,
 * 250): these panels open over the table's sticky THEAD (200), and a
 * member inside the sticky band must stay clickable.
 */
export const filterEditorPanelClass =
  'absolute z-popover mt-1 min-w-[336px] max-w-[calc(100vw-3rem)] ' +
  'bg-surface border border-border rounded-sm p-3 ' +
  'max-h-[min(560px,calc(100dvh-10rem))] overflow-y-auto'

/** Menu rows interpolate the full height constant (the fine-pointer
 *  min-h-8 base plus the 44px coarse floor - touch tablets in the 640-1023
 *  band get these popovers), with the menu typography contract: 13px text,
 *  14px icons. */
const menuRowClass =
  'w-full flex items-center gap-2.5 px-3 text-left text-[13px] text-text ' +
  `hover:bg-surface-hover transition-colors ${controlHeightClass} ` +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

/** One open popover at a time across the whole row, by construction: a
 *  single state slot every trigger swaps into. The `via` member records
 *  which surface opened an editor so the panel anchors under it (the Add
 *  filter trigger or the chip that was clicked). */
type ToolbarPopover =
  | { kind: 'date' }
  | { kind: 'editor'; defId: string; via: 'add' | 'chip' }
  | { kind: 'addMenu' }
  | { kind: 'saveMenu' }

interface FilterChipsBarProps<V, L> {
  /** The page's registry list (display order). */
  filters: FilterDef<V, L>[]
  /** The page's EFFECTIVE facet values - the same object the badge reads,
   *  so the Add-filter menu and the chips agree by construction. */
  values: V
  /** Lookups passed straight through to isActive. */
  lookups: L
  /** Resolves registry labelKeys through the page's own namespace helper
   *  (plain keys live in page namespaces, cross-page ones 'ns:'-qualified). */
  filterLabel: (key: string) => string
  /** Resolved applied chips (minus the date range - the stepper owns it)
   *  and the shared clear-all, exactly as the standalone chips row
   *  received them. */
  chips: AppliedFilterChip[]
  onClearAll: () => void
  /** Page wires each def to its editor body with options + URL writes:
   *  each def's editor needs page-derived option lists, which this
   *  component must not know about. Every change applies to the URL
   *  immediately (the editors' own full-snapshot contract). */
  renderEditor: (def: FilterDef<V, L>) => ReactNode
  /** Stepper member: wire `openDateEditor` into the stepper label's
   *  open-editor handler and `dateEditorOpen` into its expanded state.
   *  Omit on a host whose date control lives outside this row (the
   *  calendar's range label is its header) - no stepper wrapper renders,
   *  and no date editor can open from here. */
  renderStepper?: (helpers: { openDateEditor: () => void; dateEditorOpen: boolean }) => ReactNode
  /** Search member (pages with a search param). Give it a min-width floor
   *  so the wrapping row wraps instead of collapsing it. */
  search?: ReactNode
  /** Sort member (pages with an ordering param) - the existing select,
   *  pinned width, unmodified. The bar wraps it in a capture-phase seam
   *  so opening the select while a bar popover is open closes that
   *  popover first - the row never shows two floating surfaces at once. */
  sort?: ReactNode
  /** The Save view menu's rows (see SaveViewMenu): the save-default action
   *  with its hint, the matched/opened-from bookmark facts, and the
   *  bookmark form handlers. Every row the popover renders closes it
   *  first. */
  saveView: SaveViewMenuSpec
}

// Stable attach-callback ref: focuses each editor panel as it mounts so
// keyboard users land inside the editor on open (menus keep focus on
// their trigger - the listbox idiom).
const focusOnAttach = (node: HTMLElement | null) => {
  node?.focus()
}

// Focus return past the current event: a focus call issued inside a
// mousedown listener is overridden by the browser's own default action
// (which resets focus to the click target or <body> once dispatch ends),
// so the return focus lands one macrotask later.
const deferFocus = (ref: { current: HTMLElement | null }) => {
  setTimeout(() => ref.current?.focus(), 0)
}

/**
 * The 640px-and-up filter toolbar for the three Activity lists: month
 * stepper (its label opens the date editor popover), applied chips (a
 * chip body opens that filter's editor), an "Add filter" menu of inactive
 * filters, optional search and sort members, and a "Save view" menu.
 * One wrapping flex row; CSS-gated (hidden below sm, where the phone
 * filter sheet owns filtering); one popover open at a time, tracked in a
 * single state slot, with the sort member seam-wrapped so opening it
 * closes an open bar popover (the select's own outside-tap close covers
 * the reverse direction). Shared chrome self-translates through the
 * transactions namespace (the established cross-page filter home);
 * page-specific members arrive as slots.
 *
 * Escape is consumed here (document bubble-phase preventDefault +
 * stopPropagation) so nothing beneath the row reacts; the sort member's
 * own Escape handling is consumed inside its trigger and stops at the
 * React root, so it never reaches this listener. The editors themselves
 * carry no Escape handling by contract - this row owns it for every
 * popover it hosts.
 */
export default function FilterChipsBar<V, L>({
  filters,
  values,
  lookups,
  filterLabel,
  chips,
  onClearAll,
  renderEditor,
  renderStepper,
  search,
  sort,
  saveView,
}: FilterChipsBarProps<V, L>) {
  const { t } = useTranslation('transactions')
  const [openPopover, setOpenPopover] = useState<ToolbarPopover | null>(null)
  // The row wrapper contains every trigger AND every panel: one
  // outside-click listener on it closes the popover only for clicks that
  // truly leave the row (a click on another member lets that member's own
  // handler swap the popover).
  const rowRef = useRef<HTMLDivElement>(null)
  // Focus return on close for the triggers this row owns (chip-opened
  // editors return focus inside the chips row, its own contract).
  const addTriggerRef = useRef<HTMLButtonElement>(null)
  const saveTriggerRef = useRef<HTMLButtonElement>(null)
  const stepperWrapRef = useRef<HTMLDivElement>(null)

  const closePopover = (refocus = true) => {
    if (openPopover?.kind === 'addMenu' || (openPopover?.kind === 'editor' && openPopover.via === 'add')) {
      setOpenPopover(null)
      if (refocus) deferFocus(addTriggerRef)
    } else if (openPopover?.kind === 'saveMenu') {
      setOpenPopover(null)
      if (refocus) deferFocus(saveTriggerRef)
    } else if (openPopover?.kind === 'date') {
      setOpenPopover(null)
      if (refocus) {
        // The editor's trigger is the stepper's label button: it carries
        // aria-haspopup="dialog" (the only such button inside the wrapper,
        // and first in document order) and stays mounted across the close,
        // so the deferred focus lands on the live control rather than the
        // anchor div.
        const trigger =
          stepperWrapRef.current?.querySelector<HTMLButtonElement>(
            'button[aria-haspopup="dialog"]',
          ) ?? null
        deferFocus({ current: trigger })
      }
    } else {
      setOpenPopover(null)
    }
  }
  // The dismissal listeners fire the CURRENT close path through a
  // latest-ref: a mount-time closure would refocus the trigger of a
  // popover already swapped away.
  const closeRef = useRef(closePopover)
  useEffect(() => {
    closeRef.current = closePopover
  })

  const open = openPopover !== null
  useEffect(() => {
    if (!open) return
    const handleMouseDown = (e: MouseEvent) => {
      if (rowRef.current && !rowRef.current.contains(e.target as Node)) {
        // A click landing on a focusable element moves focus there through
        // the browser's own default action - never steal it. Anything else
        // dismisses the popover and hands focus back to its trigger.
        const target = e.target as HTMLElement | null
        const focusable = target && target.closest('button, a, input, select, textarea, [tabindex]:not([tabindex="-1"])')
        closeRef.current(!focusable)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Consumed Escape: nothing beneath this row reacts to the press.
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

  // Only offerable defs may enter the Add-filter menu: an unavailable
  // facet (single account, mono-currency, no budgets) cannot bind
  // anything on this workspace. Active defs are excluded by definition -
  // an entry here is never a no-op. The search def never enters either:
  // its editor is the always-visible search input sitting in this same
  // row, and an entry would open an empty editor panel (no body exists
  // for the 'search' kind).
  const inactiveDefs = filters.filter((d) => d.available && d.editor !== 'search' && !d.isActive(values, lookups))
  const dateDef = filters.find((d) => d.editor === 'date') ?? null
  const openDef =
    openPopover?.kind === 'editor' ? (filters.find((d) => d.id === openPopover.defId) ?? null) : null
  // Hoisted popover booleans: the literal-string lint flags literal
  // comparisons inside JSX expression containers, and each state drives
  // several JSX arms.
  const dateEditorOpen = openPopover?.kind === 'date'
  const addMenuOpen = openPopover?.kind === 'addMenu'
  const saveMenuOpen = openPopover?.kind === 'saveMenu'
  // Narrowed alias for the popover's defaults row: the close-first closure
  // below re-reads the slot, and null-narrowing cannot follow it in.
  const saveDefaults = saveView.defaults
  const editorViaAdd = openPopover?.kind === 'editor' && openPopover.via === 'add'
  const chipEditorId =
    openPopover?.kind === 'editor' && openPopover.via === 'chip' ? openPopover.defId : null

  const toggleDateEditor = () =>
    setOpenPopover((p) => (p?.kind === 'date' ? null : { kind: 'date' }))

  const editorPanel = (def: FilterDef<V, L>) => (
    <div
      className={filterEditorPanelClass}
      role="group"
      aria-label={filterLabel(def.labelKey)}
      tabIndex={-1}
      ref={focusOnAttach}
    >
      {renderEditor(def)}
    </div>
  )

  return (
    <div ref={rowRef} className="hidden sm:flex flex-wrap items-center gap-2 mb-3">
      {/* Stepper, wrapped so the date editor anchors below the label. The
          wrapper is only the anchor and positioning context: Escape focus
          return goes to the stepper's label button (the editor's trigger,
          located by its aria-haspopup="dialog" marker at close time).
          Hosts without a stepper in this row (the calendar) omit the
          member and the whole wrapper. The wrapper carries min-w-0
          instead of a shrink guard: it settles at whatever width the
          wrapping row allows, never flooring at the width of the wider
          editor panel it anchors (the panel is an overlay, not a layout
          claim). */}
      {renderStepper !== undefined && (
        <div ref={stepperWrapRef} className="relative min-w-0">
          {renderStepper({
            openDateEditor: toggleDateEditor,
            dateEditorOpen,
          })}
          {dateEditorOpen && dateDef !== null && editorPanel(dateDef)}
        </div>
      )}

      {/* Applied chips: the chips group also hosts chip-opened editors
          (anchored under the chip that was clicked). */}
      <AppliedFilters
        inline
        chips={chips}
        onClearAll={onClearAll}
        onOpenEditor={(defId) =>
          setOpenPopover((p) => (p?.kind === 'editor' && p.defId === defId ? null : { kind: 'editor', defId, via: 'chip' }))
        }
        editorOpenId={chipEditorId}
        renderEditorPanel={(defId) => {
          const def = filters.find((f) => f.id === defId)
          return def ? editorPanel(def) : null
        }}
      />

      {/* Add filter: a menu of inactive defs; picking one swaps straight
          into that def's editor (one transition - the menu closes as the
          editor opens). Disabled when every offerable def is active. */}
      <div className="relative shrink-0">
        <button
          ref={addTriggerRef}
          type="button"
          disabled={inactiveDefs.length === 0}
          aria-haspopup="menu"
          aria-expanded={addMenuOpen}
          onClick={() => setOpenPopover((p) => (p?.kind === 'addMenu' ? null : { kind: 'addMenu' }))}
          className={`${secondaryButtonClass} shrink-0`}
        >
          <Plus size={13} className="inline mr-1" aria-hidden="true" /> {t('listFilters.addFilter')}
        </button>
        {addMenuOpen && (
          // z-popover appended over the verbatim listboxPanelClass (the
          // right-0/py-1 composition precedent): the panel's built-in
          // z-dropdown sits below the sticky THEAD; the append raises the
          // menu over the sticky band.
          <div role="menu" aria-label={t('listFilters.addFilter')} className={`${listboxPanelClass} z-popover py-1`}>
            {inactiveDefs.map((def) => (
              <button
                key={def.id}
                type="button"
                role="menuitem"
                onClick={() => setOpenPopover({ kind: 'editor', defId: def.id, via: 'add' })}
                className={menuRowClass}
              >
                <span className="truncate">{filterLabel(def.labelKey)}</span>
              </button>
            ))}
          </div>
        )}
        {/* An editor opened through the menu anchors under the menu's own
            trigger. */}
        {editorViaAdd && openDef !== null && editorPanel(openDef)}
      </div>

      {search}

      {/* The sort member joins the one-floating-surface rule: opening it
          (a press on its trigger, or the Enter/Space/Arrow keys its
          trigger opens with) while a bar popover is open closes the bar
          popover first. The reverse direction needs no seam - the
          select's own outside-tap close fires when a bar trigger is
          pressed. The arms stay gated on a bar popover actually being
          open, so they are inert while the select's own panel interacts,
          and the close skips focus return: the press itself is about to
          move focus to the sort trigger. */}
      {sort !== undefined && (
        <div
          onMouseDownCapture={() => {
            if (openPopover !== null) closeRef.current(false)
          }}
          onKeyDownCapture={(e) => {
            if (openPopover === null) return
            if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              closeRef.current(false)
            }
          }}
        >
          {sort}
        </div>
      )}

      {/* Save view menu: row-end member, its panel anchored to the row's
          right edge. The menu closes BEFORE the bookmark modal mounts so
          Escape always faces one layer. */}
      <div className="relative shrink-0">
        <button
          ref={saveTriggerRef}
          type="button"
          aria-haspopup="menu"
          aria-expanded={saveMenuOpen}
          onClick={() => setOpenPopover((p) => (p?.kind === 'saveMenu' ? null : { kind: 'saveMenu' }))}
          className={`${secondaryButtonClass} shrink-0`}
        >
          {t('listFilters.saveView')}{' '}
          <ChevronDown
            size={12}
            className={`inline ml-1 transition-transform ${saveMenuOpen ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>
        {saveMenuOpen && (
          // Same z-popover append as the Add-filter menu - overlays the
          // sticky THEAD band. The menu closes BEFORE any row runs (no
          // focus return): the bookmark modal mounting next, or the save
          // mutation's toast, owns the next focus state - and Escape
          // always faces one layer.
          <div role="menu" aria-label={t('listFilters.saveView')} className={`${listboxPanelClass} z-popover right-0 py-1`}>
            <SaveViewMenu
              variant="menu"
              defaults={saveDefaults && {
                ...saveDefaults,
                onSelect: () => {
                  closePopover(false)
                  saveDefaults.onSelect()
                },
              }}
              matched={saveView.matched}
              openedFrom={saveView.openedFrom}
              actions={{
                onCreate: () => {
                  closePopover(false)
                  saveView.actions.onCreate()
                },
                onEdit: (bookmark) => {
                  closePopover(false)
                  saveView.actions.onEdit(bookmark)
                },
                onUpdate: (bookmark) => {
                  closePopover(false)
                  saveView.actions.onUpdate(bookmark)
                },
              }}
            />
          </div>
        )}
      </div>
    </div>
  )
}
