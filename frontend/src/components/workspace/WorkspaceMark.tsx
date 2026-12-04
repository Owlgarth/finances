import { BOOKMARK_COLOR_KEYS, bookmarkColorVar } from '../bookmarks/bookmarkMeta'
import { RecordGlyph } from '../common/IconColorPicker'
import type { Workspace } from '../../types'

/** Deterministic swatch pick for a workspace that stored no color: the same
 *  id always lands on the same palette entry (golden-ratio multiplicative
 *  hash spreads sequential ids across the palette), so two workspaces keep
 *  distinct, stable looks across renders and devices. */
function idColorKey(id: number): string {
  const hash = Math.imul(id, 0x9e3779b1) >>> 0
  return BOOKMARK_COLOR_KEYS[hash % BOOKMARK_COLOR_KEYS.length]
}

/**
 * A workspace's own mark: a square tile with its initial and color, or the
 * registry icon the workspace chose - never the accounts icon. A stored icon
 * renders through the shared RecordGlyph (the account/budget row idiom); a
 * stored color wins over the id-derived pick; null icon (the common stored
 * state, since the update wire has no clear-to-null) renders the fallback
 * tile. A null workspace renders an empty muted tile so host surfaces keep
 * their footprint while no workspace is loaded. Decorative: every host
 * carries the workspace's name as text or an aria-label.
 */
export default function WorkspaceMark({ workspace, size = 20, className }: {
  workspace: Pick<Workspace, 'id' | 'name' | 'icon' | 'color'> | null
  size?: number
  /** Appended AFTER the baked shrink-0 default - component defaults
      live inside the component; the passthrough covers surface-specific
      additions without forking the shape. */
  className?: string
}) {
  const classes = `shrink-0${className ? ` ${className}` : ''}`
  if (!workspace) {
    return (
      <span
        aria-hidden="true"
        className={`inline-block rounded-sm border border-border bg-surface-muted ${classes}`}
        style={{ width: size, height: size }}
      />
    )
  }
  if (workspace.icon !== null) {
    return <RecordGlyph icon={workspace.icon} color={workspace.color} size={size} className={className} />
  }
  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-center justify-center rounded-sm font-medium select-none ${classes}`}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(9, Math.round(size * 0.55)),
        backgroundColor: bookmarkColorVar(workspace.color ?? idColorKey(workspace.id)),
        // The initial wears the theme's background color, not white: the
        // palette variables lighten in dark mode, where white text would
        // vanish - background-as-text inverts correctly in both themes.
        color: 'var(--color-background)',
      }}
    >
      {workspace.name.trim().charAt(0).toUpperCase()}
    </span>
  )
}
