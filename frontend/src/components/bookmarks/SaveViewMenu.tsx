import { useTranslation } from 'react-i18next'
import { Bookmark as BookmarkIcon, BookmarkPlus, Save, type LucideIcon } from 'lucide-react'
import { controlHeightClass } from '../common/formStyles'
import type { Bookmark } from '../../types'

/**
 * The Save view menu's rows, shared by every surface that hosts them: the
 * 640+ toolbar's popover, the phone filter sheet's save section, and the
 * account page's header menu.
 *
 * One bookmark row set per view state: "Edit bookmark..." when the current
 * view matches a saved bookmark exactly, the update-in-place pair when the
 * view was opened from a bookmark whose saved filters no longer match, or
 * plain "Save as bookmark..." otherwise. The save-default row (with its
 * plain-words hint) leads where the surface has page defaults at all.
 *
 * Labels resolve from the bookmarks namespace inside this component; hosts
 * supply the page-specific save-default strings and pass handlers through
 * `actions` - already wrapped with the host's own close-first behavior
 * where it has one (a popover closes before any row runs; a sheet closes
 * only for rows that chain into the form modal).
 */

/** The save-default row: page-namespace label + hint, pending state, and
 *  the page's save handler. */
export interface SaveViewDefaults {
  label: string
  hint: string
  pending?: boolean
  pendingLabel?: string
  onSelect: () => void
}

/** Bookmark row handlers, already host-wrapped where the host closes
 *  first. Update fires only for the opened-from row set - a surface that
 *  passes no openedFrom never reaches it. */
export interface SaveViewBookmarkActions {
  /** Open the bookmark form in create mode for the current view. */
  onCreate: () => void
  /** Open the bookmark form in edit mode for `matched`. */
  onEdit: (bookmark: Bookmark) => void
  /** Open the bookmark form in update mode for `openedFrom`: the current
   *  view's filters replace the stored ones on save. */
  onUpdate: (bookmark: Bookmark) => void
}

/** The menu's data and handlers, host-independent: both filter hosts and
 *  the account page pass this shape to their menu rows. */
export interface SaveViewMenuSpec {
  /** The save-default row; null on a surface with no page defaults (the
   *  account page). */
  defaults: SaveViewDefaults | null
  /** The bookmark the current view matches exactly. */
  matched: Bookmark | null
  /** The bookmark the view was opened from, when the view no longer
   *  matches it. */
  openedFrom: Bookmark | null
  actions: SaveViewBookmarkActions
}

interface SaveViewMenuProps extends SaveViewMenuSpec {
  /** Popover menu rows (640+ toolbar, account header) or filter-sheet
   *  rows - same actions and strings, the sheet's row register. */
  variant: 'menu' | 'sheet'
}

// Menu rows interpolate the full height constant (the fine-pointer
// min-h-8 base plus the 44px coarse floor - touch tablets in the 640-1023
// band get these popovers), with the menu typography contract: 13px text,
// 14px icons. Twin of the filter bar's private menu row class and the
// overflow menu's - each host module keeps its own copy.
const MENU_ROW_CLASS =
  'w-full flex items-center gap-2.5 px-3 text-left text-[13px] text-text ' +
  `hover:bg-surface-hover transition-colors ${controlHeightClass} ` +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ' +
  'disabled:opacity-50 disabled:cursor-not-allowed'

// The filter sheet's save-row register: full-width 44px rows, no hover
// tint on a touch surface (active: instead), plus the disabled pair for
// the pending save-default row.
const SHEET_ROW_CLASS =
  'w-full min-h-[44px] px-4 flex items-center gap-3 text-sm text-left text-text ' +
  'transition-colors active:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed'

interface SaveViewRow {
  key: string
  Icon: LucideIcon
  /** Filled glyph: the row addresses an existing bookmark. */
  filled?: boolean
  label: string
  hint?: string
  disabled?: boolean
  select: () => void
}

export default function SaveViewMenu({ variant, defaults, matched, openedFrom, actions }: SaveViewMenuProps) {
  const { t } = useTranslation('bookmarks')

  const rows: SaveViewRow[] = []
  if (defaults !== null) {
    rows.push({
      key: 'defaults',
      Icon: Save,
      label: defaults.pending ? (defaults.pendingLabel ?? defaults.label) : defaults.label,
      hint: defaults.hint,
      disabled: defaults.pending === true,
      select: defaults.onSelect,
    })
  }
  if (matched !== null) {
    rows.push({
      key: 'edit',
      Icon: BookmarkIcon,
      filled: true,
      label: t('saveViewEdit'),
      select: () => actions.onEdit(matched),
    })
  } else if (openedFrom !== null) {
    rows.push({
      key: 'update',
      Icon: BookmarkIcon,
      filled: true,
      label: t('saveViewUpdate', { name: openedFrom.name }),
      select: () => actions.onUpdate(openedFrom),
    })
    rows.push({
      key: 'saveNew',
      Icon: BookmarkPlus,
      label: t('saveViewSaveNew'),
      select: actions.onCreate,
    })
  } else {
    rows.push({
      key: 'save',
      Icon: BookmarkPlus,
      label: t('saveViewSave'),
      select: actions.onCreate,
    })
  }

  // Hoisted so no literal comparison sits inside the JSX (the
  // literal-string lint flags it there).
  const menuVariant = variant === 'menu'
  const rowRole = menuVariant ? 'menuitem' : undefined
  const iconSize = menuVariant ? 14 : 16
  const rowClass = menuVariant ? MENU_ROW_CLASS : SHEET_ROW_CLASS

  return (
    <>
      {rows.map((row) => (
        <button key={row.key} type="button" role={rowRole} disabled={row.disabled} onClick={row.select} className={rowClass}>
          {/* The filled/stroked pair mirrors the save menu's edit-vs-add
              glyph idiom; both carry the muted tint and hide from
              assistive tech - the row's visible text is its name. */}
          {row.filled ? (
            <row.Icon size={iconSize} fill="currentColor" className="text-text-muted shrink-0" aria-hidden="true" />
          ) : (
            <row.Icon size={iconSize} strokeWidth={1.5} className="text-text-muted shrink-0" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate">{row.label}</span>
            {row.hint && <span className="block text-[11px] text-text-muted truncate">{row.hint}</span>}
          </span>
        </button>
      ))}
    </>
  )
}
