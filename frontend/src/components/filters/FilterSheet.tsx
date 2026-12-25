import type { ReactNode } from 'react'
import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Download, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import BottomSheet from '../common/BottomSheet'
import SingleChoiceEditor from './SingleChoiceEditor'
import SaveViewMenu, { type SaveViewMenuSpec } from '../bookmarks/SaveViewMenu'
import { primaryButtonClass } from '../common/formStyles'
import type { FilterDef } from '../../utils/listFilters'
import type { ParamPatch } from '../../utils/params'

/** Hub row for Sort (SingleChoiceEditor host). Absent on pages with no
 *  ordering param (Transfers). */
export interface FilterSheetSort {
  /** Effective ordering, defaulting to the page's default when unset. */
  value: string
  options: { value: string; label: string }[]
  /** The page's ordering write (maps the default value to a null param). */
  onChange: (v: string) => void
}

interface FilterSheetProps<V, L> {
  open: boolean
  onClose: () => void
  /** The page's registry build - the builder applies the facet conditions,
   *  and unavailable defs get no hub row (they cannot bind anything here). */
  filters: FilterDef<V, L>[]
  /** The page's EFFECTIVE facet values - the same object the badge reads,
   *  so hub-row and badge state agree by construction. */
  values: V
  /** Lookups passed straight through to isActive/summarize. */
  lookups: L
  /** Resolves registry labelKeys through the page's own namespace helper
   *  (plain keys live in page namespaces, cross-page ones 'ns:'-qualified). */
  filterLabel: (key: string) => string
  /** The page's URL-param updater - per-row clear writes go through it. */
  updateParams: (patch: ParamPatch) => void
  /** Page wires each def to its editor body with options + updateParams:
   *  each def's editor needs page-derived option lists, which the sheet
   *  must not know about. */
  renderEditor: (def: FilterDef<V, L>) => ReactNode
  /** The page's search input, hosted here when no visible toolbar row
   *  carries it anymore on phones (the desktop bar is unaffected). The
   *  registry's search def then gets a hub row like every other facet -
   *  label, term summary, clear - and `node` is the editor level's body.
   *  The clear handler is the page's own: the remembered-search facets
   *  clear three ways at once, which the page alone knows. */
  search?: { node: ReactNode; onClear: () => void }
  sort?: FilterSheetSort
  /** The Show menu's layer toggles (the calendar), rendered as their own
   *  group at the top of the hub - the layers decide what renders at all,
   *  so they lead the facet rows. `rows` self-translate (the owning
   *  namespace); the heading arrives translated. */
  show?: { heading: string; rows: ReactNode }
  /** The Save view menu's rows, rendered as the sheet's save section (see
   *  SaveViewMenu). Rows that chain into the bookmark form modal close the
   *  sheet first here - one overlay chain; the mutation rows keep the
   *  sheet open, the toast is the feedback. */
  saveView: SaveViewMenuSpec
  /** The view export's row, rendered after the save rows: its phone home
   *  once the page's title-row export button is desktop-only. The label
   *  arrives translated; the sheet stays open - the export's own toasts
   *  are the feedback. */
  exportAction?: { label: string; pending?: boolean; onSelect: () => void }
  /** List query total for the footer (previous total while refetching -
   *  intended; the count settles with the response). */
  total: number
  /** Footer noun, pluralized page-side: t('sheetNoun', { count: total }) -
   *  the numeral itself renders separately in font-mono. */
  footerNoun: string
}

/** Pseudo-row id for the Sort editor level. */
const SORT_ID = '__sort__'

/** Editor-level id for the search row: the search def's own registry id.
 *  A module const rather than an inline literal, so no string literal sits
 *  in a JSX position. */
const SEARCH_ID = 'search'

/** The sheet's action-row register, twin of SaveViewMenu's sheet rows
 *  (each host module keeps its own copy): full-width 44px rows, no hover
 *  tint on a touch surface (active: instead), plus the disabled pair for
 *  a pending action. */
const SHEET_ACTION_ROW_CLASS =
  'w-full min-h-[44px] px-4 flex items-center gap-3 text-sm text-left text-text ' +
  'transition-colors active:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed'

/**
 * Two-level phone filter sheet: a hub of filter rows (label + summary +
 * per-row clear) and a one-filter editor level behind each row. The page
 * owns every piece of state (open flag, URL params, queries); the sheet is
 * a presentational composition over BottomSheet. Shared filter chrome
 * self-translates through the transactions namespace (the established
 * cross-page filter home); page-specific strings arrive as props.
 *
 * Escape steps exactly one level per press: the editor level consumes it at
 * its own surfaces (the back button autofocuses on entry, so focus - and
 * with it the event path - sits inside the pinned header band; the same
 * handler sits on the band's header and the body wrapper, since body
 * controls take focus on tap), while hub-level Escape passes through to the
 * sheet container's own listener, closing the sheet. A scrim tap closes the
 * whole sheet from either level - the scrim is the container's dismiss
 * gesture, not a level stepper.
 */
export default function FilterSheet<V, L>({
  open,
  onClose,
  filters,
  values,
  lookups,
  filterLabel,
  updateParams,
  renderEditor,
  search,
  sort,
  show,
  saveView,
  exportAction,
  total,
  footerNoun,
}: FilterSheetProps<V, L>) {
  // Shared filter strings live in the transactions namespace (the
  // established cross-page home); page-specific strings arrive as props.
  const { t } = useTranslation('transactions')
  const { t: tCommon } = useTranslation('common')
  // Resolved in the body, not inside the JSX: the literal-string lint only
  // recognizes the unaliased t() callee, in attributes and children alike.
  const regionLabel = tCommon('filters.regionLabel')

  // Level state: null = hub; otherwise the open def's id (or SORT_ID).
  const [editorId, setEditorId] = useState<string | null>(null)
  // Hub-row refs for focus return on editor -> hub: the focused back button
  // unmounts with the editor level, so without an explicit return focus
  // falls to <body>.
  const rowRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  // The row to refocus after the hub becomes visible again. The hub is
  // CSS-hidden while an editor is open, and a browser refuses to focus an
  // element inside a display:none subtree - so the focus call must wait for
  // the commit that re-shows the hub.
  const pendingFocusRef = useRef<string | null>(null)

  // Close/reset adjust (prev-latch form - editorId does not gate mounting,
  // so the latch cannot get stuck): every close path the sheet cannot
  // observe (scrim, Escape at hub level, the footer button, the page's own
  // open-flag writes) funnels through the parent's open=false - reset the
  // level so the next open starts at the hub. Loop-safe: each write lands
  // on a value that disproves its own guard.
  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (!open) setEditorId(null)
  }

  const stepBack = () => {
    pendingFocusRef.current = editorId
    setEditorId(null)
  }

  // DOM-only effect (no state writes): once the level flip commits and the
  // hub is visible again, move focus to the row that opened the editor.
  useLayoutEffect(() => {
    const id = pendingFocusRef.current
    if (id === null) return
    pendingFocusRef.current = null
    rowRefs.current[id]?.focus()
  }, [editorId])

  // Editor-level Escape consume. preventDefault + stopPropagation are both
  // load-bearing: the sheet-level Escape listener is a document-level
  // bubble-phase keydown that never checks defaultPrevented, so only
  // stopping propagation keeps this press from closing the whole sheet. The
  // handler sits on BOTH editor surfaces - the pinned header band and the
  // body wrapper - because focus can sit in either (the back button
  // autofocuses on entry, the body's controls take it on tap), and a React
  // onKeyDown only sees the press while focus is inside its own subtree -
  // the same idiom as a popup consuming Escape inside a modal. No
  // document-level listener here: a closed level would then swallow the
  // sheet's close.
  const consumeEditorEscape = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    stepBack()
  }

  const onClear = (def: FilterDef<V, L>) => updateParams(def.clear())

  // Only offerable defs get hub rows: an unavailable facet (single account,
  // mono-currency, no budgets) cannot bind anything on this workspace. A
  // stale param replayed from a bookmark still counts in the badge and
  // still clears - it just has no row while the facet is empty here.
  // The search def gets no hub row from the registry walk: pages whose
  // search input sits in a visible toolbar row would open a dead second
  // surface. A page hosting its search input HERE (`search` set) gets a
  // dedicated row below instead, built from the same def.
  const offered = filters.filter((d) => d.available && d.editor !== 'search')
  // The dedicated search row, when the page hosts its search in the sheet.
  const searchDef = search !== undefined ? (filters.find((d) => d.id === SEARCH_ID) ?? null) : null
  const searchActive = searchDef !== null && searchDef.isActive(values, lookups)
  const activeDef =
    editorId !== null && editorId !== SORT_ID
      ? (filters.find((d) => d.id === editorId) ?? null)
      : null
  const editorHeading =
    editorId === SORT_ID
      ? t('listFilters.sortLabel')
      : activeDef !== null
        ? filterLabel(activeDef.labelKey)
        : ''
  // Hoisted out of the JSX: the search editor level's branch reads better
  // as a named boolean beside the other level state.
  const searchLevelOpen = editorId === SEARCH_ID && search !== undefined

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      aria-label={regionLabel}
      // While an editor level is open, its back row rides in the sheet's
      // pinned header band - it stays visible while the editor body scrolls
      // and never covers the drag handle. The hub view passes no header and
      // keeps the plain drag-handle band.
      header={
        editorId !== null ? (
          <div onKeyDown={consumeEditorEscape} className="flex items-center gap-2 px-2 py-1">
            <button
              type="button"
              // Entry focus: fires when this level mounts, putting focus
              // (and thus the Escape event path) inside the header band.
              autoFocus
              onClick={stepBack}
              aria-label={t('listFilters.backAria')}
              className="flex items-center justify-center rounded-sm text-text-muted hover:text-text hover:bg-surface-hover transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus min-h-8 min-w-8 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px]"
            >
              <ArrowLeft size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
            <span className="text-sm font-medium text-text truncate">{editorHeading}</span>
          </div>
        ) : undefined
      }
    >
      {/* Hub header (the action-sheet title idiom). */}
      <div className="px-4 pt-1 pb-2 text-[11px] font-medium uppercase tracking-wider text-text-muted truncate">
        {regionLabel}
      </div>

      {/* The hub stays MOUNTED while an editor is open, hidden by class:
          the rows' refs must stay live so stepping back can refocus the
          row that opened the editor (an unmounted row would drop focus to
          <body>). The hidden class also removes the hub from the a11y tree,
          so screen readers see one level at a time. */}
      <div className={`border-t border-border divide-y divide-border${editorId !== null ? ' hidden' : ''}`}>
          {/* The host's Show rows (the calendar's layer toggles) lead the
              hub: they sit in the same divided list as the facet rows, so
              the dividers give them the same 44px row rhythm. They take
              no editor level - each row toggles in place. */}
          {show !== undefined && (
            <>
              <div className="px-4 pt-2 pb-1 text-[11px] font-medium uppercase tracking-wider text-text-muted">
                {show.heading}
              </div>
              {show.rows}
            </>
          )}
          {offered.map((def) => {
            const active = def.isActive(values, lookups)
            // Summaries are only defined for active facets; an inactive row
            // shows its label alone (the registry's "all" placeholder is
            // the host's to render, and an empty fragment reads as all).
            const summary = active ? def.summarize(values, lookups) : ''
            return (
              // Wrapper because the row button and its clear button are
              // siblings (a button may never descend from a button). The
              // active marker is the sidebar active-nav idiom: a left
              // accent bar plus a surface tint, never color-alone - the
              // summary text also differs and the clear button appears
              // only on active rows. Inactive rows reserve the bar's space
              // (transparent left border) so text never shifts on toggle.
              <div
                key={def.id}
                className={active ? 'border-l-2 border-primary bg-surface-hover' : 'border-l-2 border-l-transparent'}
              >
                <div className="flex items-center">
                  <button
                    type="button"
                    ref={(el) => {
                      rowRefs.current[def.id] = el
                    }}
                    onClick={() => setEditorId(def.id)}
                    className="w-full min-h-[44px] px-4 flex items-center gap-3 text-left text-sm text-text transition-colors active:bg-surface-hover"
                  >
                    <span className="flex-1 min-w-0 truncate">{filterLabel(def.labelKey)}</span>
                    <span className="text-xs text-text-muted truncate">{summary}</span>
                  </button>
                  {active && (
                    <button
                      type="button"
                      onClick={() => onClear(def)}
                      aria-label={t('listFilters.clearAria')}
                      className="shrink-0 flex items-center justify-center min-h-[44px] pointer-coarse:min-w-[44px] px-3 text-text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                    >
                      <X size={14} strokeWidth={1.5} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            )
          })}
          {/* The search row, when the page hosts its search input in the
              sheet: same register as the facet rows (accent bar, term
              summary, clear), but its clear is the page's own handler -
              the remembered-search facets clear three ways at once. */}
          {searchDef !== null && search !== undefined && (
            <div className={searchActive ? 'border-l-2 border-primary bg-surface-hover' : 'border-l-2 border-l-transparent'}>
              <div className="flex items-center">
                <button
                  type="button"
                  ref={(el) => {
                    rowRefs.current[SEARCH_ID] = el
                  }}
                  onClick={() => setEditorId(SEARCH_ID)}
                  className="w-full min-h-[44px] px-4 flex items-center gap-3 text-left text-sm text-text transition-colors active:bg-surface-hover"
                >
                  <span className="flex-1 min-w-0 truncate">{filterLabel(searchDef.labelKey)}</span>
                  <span className="text-xs text-text-muted truncate">
                    {searchActive ? searchDef.summarize(values, lookups) : ''}
                  </span>
                </button>
                {searchActive && (
                  <button
                    type="button"
                    onClick={search.onClear}
                    aria-label={t('listFilters.clearAria')}
                    className="shrink-0 flex items-center justify-center min-h-[44px] pointer-coarse:min-w-[44px] px-3 text-text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                  >
                    <X size={14} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          )}
          {/* Sort row: no left accent bar (sorting never filters), the
              summary is the current option's label, and there is no clear
              button - the default option is always selectable instead. */}
          {sort && (
            <div className="border-l-2 border-l-transparent">
              <div className="flex items-center">
                <button
                  type="button"
                  ref={(el) => {
                    rowRefs.current[SORT_ID] = el
                  }}
                  onClick={() => setEditorId(SORT_ID)}
                  className="w-full min-h-[44px] px-4 flex items-center gap-3 text-left text-sm text-text transition-colors active:bg-surface-hover"
                >
                  <span className="flex-1 min-w-0 truncate">{t('listFilters.sortLabel')}</span>
                  <span className="text-xs text-text-muted truncate">
                    {sort.options.find((o) => o.value === sort.value)?.label}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>

      {editorId !== null && (
        // The body half of the editor level. Its Escape consume mirrors the
        // header band's: focus lands here once the user taps a body control,
        // and the press must step back a level, not close the sheet.
        <div onKeyDown={consumeEditorEscape}>
          <div className="pb-2">
            {editorId === SORT_ID && sort ? (
              <SingleChoiceEditor
                value={sort.value}
                options={sort.options}
                onChange={(v) => {
                  if (v !== null) sort.onChange(v)
                }}
                aria-label={t('listFilters.sortLabel')}
              />
            ) : searchLevelOpen && search !== undefined ? (
              search.node
            ) : activeDef !== null ? (
              renderEditor(activeDef)
            ) : null}
          </div>
        </div>
      )}

      {/* Save actions - the toolbar's Save view menu rows (SaveViewMenu,
          sheet variant); on phones these live here instead of the toolbar
          row. The modal-chaining rows close the sheet first, in the same
          handler commit - the params are already on the URL, so nothing is
          lost, and the two overlays never stack. */}
      <div className="border-t border-border divide-y divide-border">
        <SaveViewMenu
          variant="sheet"
          defaults={saveView.defaults}
          matched={saveView.matched}
          openedFrom={saveView.openedFrom}
          actions={{
            onCreate: () => {
              onClose()
              saveView.actions.onCreate()
            },
            onEdit: (bookmark) => {
              onClose()
              saveView.actions.onEdit(bookmark)
            },
            onUpdate: (bookmark) => {
              onClose()
              saveView.actions.onUpdate(bookmark)
            },
          }}
        />
        {/* The view export, when the page moved its title-row button off
            phones into this sheet. The row keeps the sheet open: the
            export's own loading/success toasts are the feedback. */}
        {exportAction !== undefined && (
          <button
            type="button"
            disabled={exportAction.pending === true}
            onClick={exportAction.onSelect}
            className={SHEET_ACTION_ROW_CLASS}
          >
            <Download size={16} strokeWidth={1.5} className="text-text-muted shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{exportAction.label}</span>
          </button>
        )}
      </div>

      {/* Footer: full-width primary, closes the sheet. The count renders
          font-mono (the bookmark-modal numeral idiom); while the list
          refetches the previous total shows - intended. The phone floor
          co-applies with the coarse-pointer floor at the same 44px, so
          compiled-sheet order between them is irrelevant. */}
      <div className="sticky bottom-0 bg-surface border-t border-border p-3">
        <button type="button" onClick={onClose} className={`${primaryButtonClass} w-full max-sm:min-h-[44px]`}>
          {t('listFilters.show')} <span className="font-mono">{total}</span> {footerNoun}
        </button>
      </div>
    </BottomSheet>
  )
}
