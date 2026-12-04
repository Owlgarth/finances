import { NavLink, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'

import { useUserPreferences } from '../../contexts/UserPreferencesContext'
import { useVisibleBookmarks } from '../../hooks/useBookmarks'
import { bookmarkIsActive, bookmarkLinkState, bookmarkTargetPath } from '../../utils/bookmarks'
import { controlHeightClass } from '../common/formStyles'
import { BookmarkGlyph } from './bookmarkMeta'

/** The three Activity-tab list kinds: the only kinds a chip row hosts. */
type SavedViewChipKind = 'transactions' | 'planned' | 'transfers'

interface Props {
  /** The open tab's kind; the row lists pinned bookmarks of this kind only. */
  kind: SavedViewChipKind
}

const CHIP_CLASS =
  'flex shrink-0 items-center gap-1.5 rounded-sm border px-2.5 text-xs transition-colors ' +
  `${controlHeightClass} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus `

/** Phone saved-view chip row under the Activity tabs: one chip per pinned
 *  bookmark of the open tab, in the order set on the Bookmarks page; the
 *  chip whose saved view the current URL is (exact params match) is
 *  selected. Renders nothing while the tab has no pinned bookmarks. The
 *  whole row is phone-only (sm:hidden): from 640px up the sidebar carries
 *  the same links, and the chips would only duplicate it. */
export default function SavedViewChips({ kind }: Props) {
  const { t } = useTranslation('bookmarks')
  const location = useLocation()
  const { visible } = useVisibleBookmarks()
  const { calendarStartDay } = useUserPreferences()

  const chips = visible.filter((b) => b.kind === kind)
  if (chips.length === 0) return null

  return (
    <div
      role="group"
      aria-label={t('chipsAria')}
      className="mb-3 flex gap-2 overflow-x-auto scrollbar-none sm:hidden"
    >
      {chips.map((b) => (
        <NavLink
          key={b.id}
          to={bookmarkTargetPath(b, calendarStartDay)}
          state={bookmarkLinkState(b)}
          className={() =>
            `${CHIP_CLASS} ${
              bookmarkIsActive(b, location, calendarStartDay)
                ? 'border-primary bg-surface-hover text-text font-medium'
                : 'border-border bg-surface text-text-muted hover:bg-surface-hover hover:text-text'
            }`
          }
        >
          <BookmarkGlyph bookmark={b} size={14} strokeWidth={1.5} />
          <span className="whitespace-nowrap">{b.name}</span>
        </NavLink>
      ))}
    </div>
  )
}
