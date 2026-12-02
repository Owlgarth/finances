import { useState } from 'react'
import toast from 'react-hot-toast'
import { ChevronDown, ChevronUp, Pencil, Star, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { Favorite } from '../../types'
import { useAuth } from '../../contexts/AuthContext'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useFavorites, useMoveFavorite } from '../../hooks/useFavorites'
import { useFavoriteDeferredDelete } from '../../hooks/useDeferredDelete'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { tappableProps } from '../../utils/tappable'
import { formatAmount } from '../../utils/format'
import { getApiErrorMessage } from '../../utils/errors'
import ActionSheet from '../common/ActionSheet'
import EmptyState from '../common/EmptyState'
import { SkeletonRows } from '../common/Skeleton'
import FavoriteFormModal from '../transactions/FavoriteFormModal'

// Adjacent icon buttons: pointer-coarse 44px floors with a negative vertical
// margin so the row height stays put while the neighbors stay flush. NOT
// .touch-hit - its expanded absolute hit area would overlap the neighboring
// chevron buttons. Copy of the BookmarksPage constant (second consumer;
// extract at the third).
const chevronButtonClass =
  'flex items-center justify-center p-1.5 rounded-none pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] pointer-coarse:-my-2 ' +
  'text-text-muted hover:text-text hover:bg-surface-hover transition-colors disabled:opacity-30 disabled:cursor-not-allowed ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

// Pointer-fine-only hover actions - never rendered on touch, so no coarse
// floors are needed. Delete is the destructive outlier.
const hoverActionButtonClass =
  'text-text-muted hover:text-text p-1 rounded-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'
const hoverDeleteButtonClass =
  'text-text-muted hover:text-negative hover:bg-negative-bg p-1 rounded-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

/** Settings body for the user's favorites: one row per favorite with move
 *  chevrons, edit and deferred delete with Undo. Favorites are personal
 *  (per user + workspace), so the title line names the signed-in user. */
export default function FavoritesSection() {
  const { t } = useTranslation('settings')
  const { user } = useAuth()
  const { workspace } = useWorkspace()
  const isTouch = useIsTouch()

  const { data: favorites = [], isLoading } = useFavorites(workspace != null)
  const moveMutation = useMoveFavorite()
  const { request: requestDelete, pendingId } = useFavoriteDeferredDelete()

  const [editing, setEditing] = useState<Favorite | null>(null)
  // Touch replacement for the hover action group.
  const [rowAction, setRowAction] = useState<Favorite | null>(null)

  // Moves are quiet on success (the refetched list order is the feedback);
  // errors toast with the server's own message preferred over the fallback.
  const onQuietError = (error: unknown) => toast.error(getApiErrorMessage(error, t('favorites.updateFailed')))
  const move = (favorite: Favorite, direction: 'up' | 'down') =>
    moveMutation.mutate({ id: favorite.id, direction }, { onError: onQuietError })

  // The pending row disappears for the Undo window; the empty-state gate
  // stays on the UNFILTERED list so deleting the only row never flashes it.
  const visibleFavorites = favorites.filter((favorite) => favorite.id !== pendingId)
  // Move-at-ends state for the sheet's disabled rows (the chevron buttons
  // read their own index directly).
  const actionIndex = rowAction ? favorites.findIndex((favorite) => favorite.id === rowAction.id) : -1

  const ownerName = user?.full_name ? user.full_name : (user?.email ?? '')

  return (
    <div className="space-y-4">
      <div>
        <h4 className="text-sm font-medium text-text mb-1">{t('favorites.sectionTitle')}</h4>
        <p className="text-sm text-text-muted min-w-0 break-words">{t('favorites.forUser', { name: ownerName })}</p>
      </div>

      {isLoading ? (
        <SkeletonRows count={3} rowClassName="h-14 w-full" />
      ) : favorites.length === 0 ? (
        <EmptyState
          icon={<Star size={48} strokeWidth={1.5} className="text-text-muted/30" />}
          heading={t('favorites.emptyTitle')}
          message={t('favorites.emptyMessage')}
        />
      ) : (
        <div className="border border-border rounded-sm bg-surface divide-y divide-border">
          {visibleFavorites.map((favorite, index) => (
            <div
              key={favorite.id}
              {...(isTouch ? tappableProps(() => setRowAction(favorite)) : {})}
              className={`flex items-center gap-3 px-4 py-3 text-sm group ${
                isTouch ? 'active:bg-surface-hover transition-colors cursor-pointer' : ''
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="text-text truncate">
                  {favorite.name}
                  {favorite.amount !== null && (
                    <span className="ml-2 font-mono text-xs text-text-muted">{formatAmount(favorite.amount)}</span>
                  )}
                </div>
                <div className="text-[11px] text-text-muted truncate">{favorite.description}</div>
                <div className="text-[10px] text-text-muted truncate">
                  {favorite.account_name ?? t('favorites.noAccount')}
                  {' · '}
                  {favorite.category_name ?? t('favorites.uncategorized')}
                </div>
              </div>
              {/* Always-visible controls; chevrons disabled at list ends.
                  The wrapper swallows click and the activation keys so
                  acting on a chevron never ALSO opens the row's touch
                  action sheet (events would bubble into the tappable row
                  handlers). */}
              <div
                className="flex items-center gap-1 shrink-0"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
                }}
              >
                <button
                  type="button"
                  onClick={() => move(favorite, 'up')}
                  disabled={index === 0}
                  title={t('favorites.moveUpAria', { name: favorite.name })}
                  aria-label={t('favorites.moveUpAria', { name: favorite.name })}
                  className={chevronButtonClass}
                >
                  <ChevronUp size={14} strokeWidth={1.5} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => move(favorite, 'down')}
                  disabled={index === favorites.length - 1}
                  title={t('favorites.moveDownAria', { name: favorite.name })}
                  aria-label={t('favorites.moveDownAria', { name: favorite.name })}
                  className={chevronButtonClass}
                >
                  <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </div>
              {/* Hover reveals are pointer-fine only - on touch the row tap
                  opens the action sheet instead. */}
              {!isTouch && (
                <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button
                    type="button"
                    onClick={() => setEditing(favorite)}
                    title={t('favorites.editAria', { name: favorite.name })}
                    aria-label={t('favorites.editAria', { name: favorite.name })}
                    className={hoverActionButtonClass}
                  >
                    <Pencil size={14} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => requestDelete(favorite)}
                    title={t('favorites.deleteAria', { name: favorite.name })}
                    aria-label={t('favorites.deleteAria', { name: favorite.name })}
                    className={hoverDeleteButtonClass}
                  >
                    <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Edit: mount-per-use (the modal's contract - the conditional render
          IS the open/close). key forces a remount if the edit target ever
          swaps while mounted. */}
      {editing && (
        <FavoriteFormModal key={editing.id} favorite={editing} onClose={() => setEditing(null)} />
      )}

      {/* Touch replacement for the hover group; the sheet closes before
          running an action, so edit/delete chain into modal/undo safely. */}
      <ActionSheet
        open={!!rowAction}
        onClose={() => setRowAction(null)}
        title={rowAction?.name}
        actions={
          rowAction
            ? [
                {
                  label: t('favorites.moveUp'),
                  icon: ChevronUp,
                  disabled: actionIndex === 0,
                  onSelect: () => move(rowAction, 'up'),
                },
                {
                  label: t('favorites.moveDown'),
                  icon: ChevronDown,
                  disabled: actionIndex === favorites.length - 1,
                  onSelect: () => move(rowAction, 'down'),
                },
                {
                  label: t('favorites.editAria', { name: rowAction.name }),
                  icon: Pencil,
                  onSelect: () => setEditing(rowAction),
                },
                {
                  label: t('favorites.deleteAria', { name: rowAction.name }),
                  icon: Trash2,
                  destructive: true,
                  onSelect: () => requestDelete(rowAction),
                },
              ]
            : []
        }
      />
    </div>
  )
}
