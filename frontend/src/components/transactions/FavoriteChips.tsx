import { useTranslation } from 'react-i18next'

import type { Favorite } from '../../types'
import { formatAmount } from '../../utils/format'
import { controlHeightClass } from '../common/formStyles'

interface Props {
  /** The user's favorites in position order. An empty or still-loading list
   *  renders nothing - the row appears only once there is something to tap. */
  favorites: Favorite[]
  /** Applies the tapped favorite to the host form (the host owns the fill
   *  and the follow-up focus; this component is presentational). */
  onApply: (favorite: Favorite) => void
}

/** Horizontally scrolling quick-fill row above the new-record type control:
 *  one chip per favorite (its name, plus the amount when the favorite
 *  carries one). Transfer mode renders no row - a favorite fills an
 *  expense/income record, never a transfer. */
export default function FavoriteChips({ favorites, onApply }: Props) {
  const { t } = useTranslation('transactions')
  if (favorites.length === 0) return null
  return (
    <div role="group" aria-label={t('favorites.chipsAria')} className="overflow-x-auto max-sm:scrollbar-none sm:scrollbar-thin">
      <div className="flex gap-2">
        {favorites.map((favorite) => (
          <button
            key={favorite.id}
            type="button"
            onClick={() => onApply(favorite)}
            className={`flex shrink-0 items-center gap-1.5 rounded-sm border border-border bg-surface px-2.5 text-xs text-text hover:bg-surface-hover active:bg-surface-hover transition-colors ${controlHeightClass} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus`}
          >
            <span className="whitespace-nowrap">{favorite.name}</span>
            {favorite.amount !== null && (
              <span className="whitespace-nowrap font-mono font-medium tabular-nums text-text-muted">
                {formatAmount(favorite.amount)}
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  )
}
