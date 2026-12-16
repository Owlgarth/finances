import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react'

/** Structural option shape shared by Select and MultiSelect. */
export interface ListboxOption<T extends string | number> {
  value: T
  label: ReactNode
  /** A second value on the right of the label (a balance, a currency code). */
  secondary?: ReactNode
  /** Glyph rendered before the label (a record's icon). Must stay out of
   *  `label`: type-ahead and the search box read the label as a string, and
   *  a non-string label falls back to matching the raw value. */
  leading?: ReactNode
}

export interface UseListboxPanelOptions<T extends string | number> {
  /** Full option list; search filtering happens inside the hook. */
  options: ListboxOption<T>[]
  /** Whether the panel shows the search input. */
  searchable: boolean
  /** Mirrors the component's `disabled` prop; trigger keydown no-ops when set. */
  disabled: boolean
  /** Current tier from `useBreakpoint()` - keys the sheet scroll-into-view effect. */
  isMobile: boolean
  /** Highlight index applied when the panel opens (caller derives it from its selection). */
  initialHighlightIndex: number
  /**
   * Enter/Space on the highlighted row (index into `filteredOptions`). The caller
   * owns the semantics: Select picks and closes; MultiSelect toggles and stays open.
   */
  onActivate: (index: number) => void
  /**
   * Resolves the phone sheet's title when the panel opens. A function, not a
   * value: the title can come from the trigger's label in the DOM, and a DOM
   * read belongs in the handler that opens the panel, never in render. The
   * namespace default is the caller's to apply when this returns undefined.
   */
  getSheetTitle?: () => string | undefined
  /**
   * Render the desktop panel through a body portal at fixed viewport
   * coordinates beside the trigger instead of anchored inside the wrapper:
   * for triggers inside clipping scroll containers (a form shell's
   * overflow-y-auto body cuts an anchored panel off after its first rows).
   * The coordinates are captured from the trigger at the open edge; any
   * scroll outside the panel closes it so they can never drift, and the
   * panel flips above the trigger - clamping its height - when there is not
   * enough room below. The same side preference runs horizontally: when the
   * room to the right of the trigger is the tighter side, the panel anchors
   * to the trigger's right edge and grows leftward, and its width caps at
   * the chosen side's room so it stays inside the viewport. The scroll-close
   * is desktop-only: on mobile the
   * consumer renders its sheet and there are no fixed coordinates to
   * protect (and no portaled panelRef to exempt), so scrolling never
   * closes it. Anchored consumers omit it and see no change.
   */
  floating?: boolean
  /**
   * Custom search predicate, replacing the default case-insensitive
   * substring match against the rendered label. For pickers whose
   * searchable text exceeds what the label shows (the currency picker also
   * matches the English catalog name and the symbol, neither of which the
   * label carries). Implementors trim the query themselves.
   */
  matches?: (opt: ListboxOption<T>, query: string) => boolean
}

/** Stringify an option for type-ahead matching (falls back to value for non-string labels). */
export function optionToString<T extends string | number>(opt: ListboxOption<T>): string {
  return typeof opt.label === 'string' ? opt.label : String(opt.value)
}

/** Case-insensitive substring match for the search box. */
function matchesQuery<T extends string | number>(opt: ListboxOption<T>, query: string): boolean {
  return optionToString(opt).toLowerCase().includes(query.trim().toLowerCase())
}

/**
 * The trigger's visible label text, for the mobile sheet's title: the
 * associated label's first non-empty text node - not the whole
 * textContent, which drags descendant marker spans into the header (a
 * required-field label reading "Account *" would title the sheet
 * "Account *"). Falls back to the whole textContent when the label has
 * no text node of its own (all its text lives in descendant elements).
 * An empty or absent read returns undefined so the caller's fallback
 * chain applies. Reads the DOM: call from the open-edge handler the
 * hook invokes for `getSheetTitle`, never in render.
 */
export function triggerLabelText(trigger: HTMLButtonElement | null): string | undefined {
  const label = trigger?.labels?.[0]
  if (!label) return undefined
  const textNode = Array.from(label.childNodes).find(
    (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== '',
  )
  const text = (textNode?.textContent ?? label.textContent)?.trim()
  return text || undefined
}

const TYPE_AHEAD_RESET_MS = 500

// Height cap the floating placement clamps against, mirroring
// listboxPanelClass's max-h-[280px]. A literal here because the hooks layer
// does not import from components/; if the class cap changes, change this
// with it - placement stays viewport-safe either way (the inline maxHeight
// derives from the same constant), only the full-height-versus-clamp
// threshold drifts.
const FLOATING_PANEL_MAX_HEIGHT = 280

// Gap between the floating panel and its trigger, matching the anchored
// panel's mt-1.
const FLOATING_PANEL_GAP = 4

// Breathing room the floating panel keeps from the viewport edge on the
// side it opens toward: the horizontal maxWidth is derived from the
// trigger's position, trimmed by this margin.
const FLOATING_PANEL_VIEWPORT_MARGIN = 8

/**
 * Center the selected sheet option in its scroll container. Shared by the
 * [open, isMobile] effect (list node already attached) and the attach
 * callback (list freshly mounted). DOM-only and idempotent: a double fire
 * lands on the same scrollTop. The scroll-into-view call is safe here even
 * though the desktop popover rule bans it (manual scrollTop math, PeriodPicker's
 * desktop effect): a sheet row's only scrollable ancestor while open is the
 * sheet panel itself, because useOverlay holds the body scroll lock from
 * the open commit onward - before the list ever attaches.
 */
function scrollSelectedIntoView(list: HTMLDivElement) {
  list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'center' })
}

/**
 * Open/highlight/search/type-ahead state machine shared by Select,
 * MultiSelect, PeriodPicker and CategoryPicker. Owns the open flag, the
 * highlight ring, the search query and filtering, outside-click close,
 * reset-on-close, mobile scroll-into-view, the opt-in floating desktop
 * panel (portaled fixed coordinates with scroll-close), and both keydown
 * handlers. Callers keep only their selection semantics (`onActivate`) and
 * the trigger/label rendering.
 */
export function useListboxPanel<T extends string | number>({
  options,
  searchable,
  disabled,
  isMobile,
  initialHighlightIndex,
  onActivate,
  getSheetTitle,
  floating = false,
  matches,
}: UseListboxPanelOptions<T>) {
  const [open, setOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(-1)
  const [searchQuery, setSearchQuery] = useState('')
  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const sheetListRef = useRef<HTMLDivElement>(null)
  const typeAheadRef = useRef<{ buffer: string; t: number }>({ buffer: '', t: 0 })
  // The sheet's title, resolved at the open edge by `getSheetTitle`. It is
  // deliberately not cleared on close: the sheet stays mounted for its exit
  // animation and would lose its header mid-slide. Every open resolves it
  // again, so a stale value never survives into a visible sheet.
  const [sheetTitle, setSheetTitle] = useState<string | undefined>(undefined)

  // The floating desktop panel's inline style: fixed coordinates captured
  // from the trigger's viewport rect at the open edge (an event handler, so
  // no render-time reads of layout). Null keeps the caller's portal from
  // rendering before the first open; anchored consumers never read it.
  const [floatingPanelStyle, setFloatingPanelStyle] = useState<CSSProperties | null>(null)
  // The floating panel portals outside the wrapper, so the outside-mousedown
  // dismissal must count it as "inside" (same idiom as OverflowMenu's
  // floating panelRef; it stays null for anchored panels).
  const panelRef = useRef<HTMLDivElement | null>(null)

  // Latest-ref mirror of `open` for the attach callback below. Render-time
  // ref writes are illegal (react-hooks/refs), so a ref-write-only effect
  // keeps it current; that effect runs on the open commit, which is BEFORE
  // the later commit where the sheet list attaches, so the callback always
  // reads fresh state (same idiom as the skill's latest-ref rule).
  const openRef = useRef(open)
  useEffect(() => {
    openRef.current = open
  }, [open])

  // Sheet list attach/detach signal. Dual-path scroll delivery with the
  // [open, isMobile] effect below: refs attach BEFORE effects, so on a
  // fresh open this callback runs while openRef.current is still false
  // (the sync effect above has not run yet) and skips - the scroll
  // effect, declared after the openRef sync, delivers the fresh-open
  // scroll. The callback's scroll branch covers node attaches outside an
  // open transition (a remount of the sheet list while open stays true)
  // and fires as the detach signal on unmount. Identity must stay stable
  // ([] deps): an unstable callback makes React detach/reattach the ref
  // on every render, which would re-scroll on every search keystroke
  // while the sheet is open.
  const attachSheetList = useCallback((node: HTMLDivElement | null) => {
    sheetListRef.current = node
    if (node && openRef.current) scrollSelectedIntoView(node)
  }, [])

  const baseId = useId()
  const optionId = (i: number) => `${baseId}-opt-${i}`
  const sheetTitleId = `${baseId}-title`

  // The caller's predicate wins when provided (a picker whose searchable
  // text exceeds the rendered label); the default matches the label.
  const matchOption = matches ?? matchesQuery
  const filteredOptions =
    searchable && searchQuery ? options.filter((opt) => matchOption(opt, searchQuery)) : options

  // Close on outside pointer-down while open. Focus goes back to the trigger
  // BEFORE the panel is torn down. After an option click, or a click into the
  // panel's search input, focus sits inside the panel, and removing a focused
  // element fires no blur: a host that commits on blur (the record and the
  // settings row editors) never learns that the user left, and its editor
  // stays open with nothing focused. With focus on the trigger the panel
  // unmounts nothing focused, and the pointer-down's own default focus change
  // then fires the blur the host needs. A focus call made during a mousedown
  // only lasts until that default action, which is exactly what is wanted
  // here; on a trigger that already holds focus the call changes nothing.
  // preventScroll: the hand-off is about events, not the viewport.
  useEffect(() => {
    if (!open) return
    function handlePointerDown(e: MouseEvent) {
      const target = e.target as Node
      if (wrapperRef.current?.contains(target) || panelRef.current?.contains(target)) return
      triggerRef.current?.focus({ preventScroll: true })
      setOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    return () => document.removeEventListener('mousedown', handlePointerDown)
  }, [open])

  // A floating panel closes on any scroll outside itself: its coordinates
  // are viewport-fixed, so a scroll would strand it away from its trigger.
  // Desktop only: a floating consumer that adapts to mobile (CategoryPicker)
  // renders the phone panel as a BottomSheet with no fixed coordinates to
  // drift, and the exemption's panelRef is attached only to the desktop
  // portal - on mobile it is null, so every scroll, including the sheet
  // list's own swipe and the open-time scroll-into-view, would close the
  // sheet the moment it is touched. The capture-phase window listener also
  // sees scrolls of inner containers (a form shell's scroll body), which do
  // not bubble; scrolls INSIDE the panel - its own clamped, scrolling option
  // list - keep it open. Focus goes back to the trigger before the teardown
  // with preventScroll: it may itself be scrolled out of view, and the
  // hand-off is about events, not the viewport (same reasoning as the
  // outside-click dismissal above). No closePanel call here: a plain
  // setOpen(false) covers the reset through the actual-vs-desired adjust
  // below, without re-subscribing this listener on every render.
  useEffect(() => {
    if (!open || !floating || isMobile) return
    function handleCloseOnScroll(e: Event) {
      if (panelRef.current?.contains(e.target as Node)) return
      triggerRef.current?.focus({ preventScroll: true })
      setOpen(false)
    }
    window.addEventListener('scroll', handleCloseOnScroll, true)
    return () => window.removeEventListener('scroll', handleCloseOnScroll, true)
  }, [open, floating, isMobile])

  // Reset transient panel state when the panel closes. Three cooperating
  // layers: openPanel re-seeds the search and highlight at the open edge,
  // closePanel clears both at its close edge (deterministic, but they only
  // cover the paths that route through those handlers), and this
  // actual-vs-desired render adjust is the safety net for every other close
  // path - Tab key, outside-click, the Select/MultiSelect trigger toggles
  // via the returned setOpen, and any future direct setOpen(false). The
  // handler layers exist because the adjust is render-conditional: it only
  // retries on a render that commits while open=false, so a close/reopen
  // sequence with no committing open=false render between them (the
  // nested-sheet case: a searchable Select's sheet opened inside a form
  // modal's own mobile sheet, where a stale typed search was observed
  // surviving a scrim-tap close and reopen) would leak the search into the
  // reopened panel. The edge seeding removes that dependence: every open
  // starts clean regardless of what the previous session left. Not a
  // reset effect and not a prev-open latch: `open` flips closed from five
  // call sites across this hook and its callers (closePanel, Tab key,
  // outside-click, the Select/MultiSelect trigger toggles via the returned
  // setOpen), so handler seeding alone cannot cover every path and a future
  // direct setOpen(false) would silently reintroduce the stale-search bug
  // without this adjust. A latch form could apply the latch while its
  // companion updates get discarded when a parent's render-phase update
  // re-renders this subtree (the BottomSheet deadlock class); the
  // actual-vs-desired guard stays truthy until the state really changes,
  // so a dropped update is retried on the next render. openPanel re-seeds
  // the highlight on every open, so clearing to -1 in closePanel and here
  // only drops the closed dropdown's ring.
  if (!open && (searchQuery !== '' || highlightedIndex !== -1)) {
    setSearchQuery('')
    setHighlightedIndex(-1)
  }

  // Sheet: bring the selected option into view on open (long lists -
  // currencies, categories). Covers the paths where the list node is
  // already attached: reopening within BottomSheet's 80ms exit window (the
  // node never detached, so the attach callback does not fire) and a
  // desktop->mobile resize while open. The fresh-open path (list mounts one
  // commit after `open`) is owned by the attach callback above.
  useEffect(() => {
    if (!open || !isMobile) return
    if (sheetListRef.current) scrollSelectedIntoView(sheetListRef.current)
  }, [open, isMobile])

  // Capture the floating panel's fixed coordinates from the trigger's
  // viewport rect at the open edge. Prefers below at full height; flips
  // above the trigger when below cannot fit the full panel and above has
  // more room; otherwise clamps below. The inline maxHeight derives from
  // the same cap as the panel class's, so it only ever matches or tightens
  // it; minWidth floors the panel at the trigger width because the class's
  // min-w-full would resolve against the viewport at position: fixed.
  // Horizontally the same side preference: the default anchors the panel's
  // left edge to the trigger (the anchored panel's static position), but a
  // content-sized (w-max) panel under a trigger at a container's right
  // edge - the amount row's 96px currency code button - would run past the
  // viewport, so when the room to the right of the trigger is the tighter
  // side the panel's right edge anchors to the trigger's instead and it
  // grows leftward. maxWidth caps the panel at the chosen side's room
  // (floored at the trigger width), so a label wider than both sides
  // truncates inside the viewport instead of overflowing it.
  function captureFloatingPlacement() {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const spaceBelow = window.innerHeight - rect.bottom
    const spaceAbove = rect.top
    const openAbove =
      spaceBelow < FLOATING_PANEL_MAX_HEIGHT + FLOATING_PANEL_GAP && spaceAbove > spaceBelow
    const available = openAbove ? spaceAbove : spaceBelow
    const maxHeight = Math.max(0, Math.min(FLOATING_PANEL_MAX_HEIGHT, available - FLOATING_PANEL_GAP))
    const openLeftward = window.innerWidth - rect.left < rect.right
    const maxWidth = Math.max(
      rect.width,
      (openLeftward ? rect.right : window.innerWidth - rect.left) - FLOATING_PANEL_VIEWPORT_MARGIN,
    )
    setFloatingPanelStyle({
      position: 'fixed',
      minWidth: rect.width,
      maxWidth,
      maxHeight,
      ...(openLeftward ? { right: window.innerWidth - rect.right } : { left: rect.left }),
      ...(openAbove
        ? { bottom: window.innerHeight - rect.top + FLOATING_PANEL_GAP }
        : { top: rect.bottom + FLOATING_PANEL_GAP }),
    })
  }

  function openPanel() {
    if (floating) captureFloatingPlacement()
    setOpen(true)
    setSearchQuery('')
    setHighlightedIndex(initialHighlightIndex)
    setSheetTitle(getSheetTitle?.())
  }

  function closePanel(returnFocus: boolean) {
    setOpen(false)
    setSearchQuery('')
    setHighlightedIndex(-1)
    if (returnFocus) triggerRef.current?.focus()
  }

  function handleTriggerKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return

    if (!open) {
      // Let native Enter/Space activation open via onClick; intercept only arrows.
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        openPanel()
      }
      return
    }

    const count = filteredOptions.length
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        setHighlightedIndex((prev) => (count === 0 ? -1 : prev < 0 ? 0 : (prev + 1) % count))
        break
      case 'ArrowUp':
        e.preventDefault()
        setHighlightedIndex((prev) => (count === 0 ? -1 : prev <= 0 ? count - 1 : prev - 1))
        break
      case 'Home':
        e.preventDefault()
        setHighlightedIndex(count === 0 ? -1 : 0)
        break
      case 'End':
        e.preventDefault()
        setHighlightedIndex(count === 0 ? -1 : count - 1)
        break
      case 'Enter':
      case ' ':
        e.preventDefault()
        if (highlightedIndex >= 0) onActivate(highlightedIndex)
        else closePanel(true)
        break
      case 'Escape':
        e.preventDefault()
        // Consume the key: without this, a surrounding Modal's document-level
        // Escape listener (useOverlay) fires too and closes the whole dialog.
        e.stopPropagation()
        closePanel(true)
        break
      case 'Tab':
        setOpen(false)
        break
      default:
        // Printable char → type-ahead jump to first matching label.
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault()
          const now = Date.now()
          const ta = typeAheadRef.current
          const buffer = now - ta.t < TYPE_AHEAD_RESET_MS ? ta.buffer + e.key : e.key
          typeAheadRef.current = { buffer, t: now }
          const lower = buffer.toLowerCase()
          const idx = filteredOptions.findIndex((opt) =>
            optionToString(opt).toLowerCase().startsWith(lower),
          )
          if (idx >= 0) setHighlightedIndex(idx)
        }
        break
    }
  }

  // The search inputs are focusable, so keys pressed there bypass the trigger
  // handler. Escape must be consumed here too (same reason as the trigger:
  // a surrounding Modal's document-level listener would close the dialog),
  // and Enter must not trigger implicit submission of a surrounding <form> -
  // it picks the highlighted/first match instead.
  function handleSearchKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      closePanel(true)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (filteredOptions.length === 0) return
      // Desktop keeps highlightedIndex valid on each keystroke; the mobile
      // sheet has no highlight, so fall back to the first match.
      const i = highlightedIndex >= 0 && highlightedIndex < filteredOptions.length ? highlightedIndex : 0
      onActivate(i)
    }
  }

  /**
   * Search input onChange. `highlightFirst` resets the highlight to the first
   * match - the desktop dropdown does this on each keystroke; the mobile sheet
   * has no visible highlight, so it passes `false`.
   */
  function handleSearchChange(value: string, highlightFirst: boolean) {
    setSearchQuery(value)
    if (highlightFirst) setHighlightedIndex(0)
  }

  return {
    open,
    setOpen,
    highlightedIndex,
    searchQuery,
    filteredOptions,
    wrapperRef,
    triggerRef,
    // Callback ref (not the RefObject) so consumers' `ref={sheetListRef}`
    // sites need no changes AND fresh-mount scroll works; see the attach callback.
    sheetListRef: attachSheetList,
    // The floating desktop panel's ref + fixed-position style: the caller
    // attaches the ref to the portaled panel and spreads the style onto it.
    // Anchored consumers never destructure them.
    panelRef,
    floatingPanelStyle,
    optionId,
    sheetTitle,
    sheetTitleId,
    openPanel,
    closePanel,
    handleTriggerKeyDown,
    handleSearchKeyDown,
    handleSearchChange,
  }
}
