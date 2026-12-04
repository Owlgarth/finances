import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import toast from 'react-hot-toast'
import {
  ArrowDown, ArrowUp, Bookmark as BookmarkIcon, MoreHorizontal, Pencil, Pin, PinOff, Trash2,
} from 'lucide-react'
import type { Bookmark } from '../types'
import {
  useBookmarks,
  useDeleteBookmark,
  useMoveBookmark,
  useSetBookmarkVisibility,
  useUndoBookmarkDelete,
} from '../hooks/useBookmarks'
import { useBookmarkSummaryLookups } from '../hooks/useBookmarkSummaries'
import { describeView } from '../utils/bookmarkSummary'
import { BookmarkGlyph } from '../components/bookmarks/bookmarkMeta'
import { useUserPreferences } from '../contexts/UserPreferencesContext'
import { useIsTouch } from '../hooks/useBreakpoint'
import { bookmarkLinkState, bookmarkTargetPath } from '../utils/bookmarks'
import { getApiErrorMessage } from '../utils/errors'
import ActionSheet, { type ActionSheetAction } from '../components/common/ActionSheet'
import OverflowMenu, { OVERFLOW_TRIGGER_CLASS } from '../components/common/OverflowMenu'
import EmptyState from '../components/common/EmptyState'
import { secondaryButtonClass } from '../components/common/formStyles'
import { SkeletonRows } from '../components/common/Skeleton'
import UndoToast from '../components/common/UndoToast'
import BookmarkFormModal from '../components/modals/bookmarks/BookmarkFormModal'
import PageHeader from '../components/layout/PageHeader'

// Row marker chip (the currencies section's state chips): a pinned row is
// the one that shows in the sidebar and the phone menu, and the chip says
// so without hosting a second control on the row.
const pinnedChipClass =
  'inline-flex shrink-0 px-2 py-0.5 border border-border rounded-sm font-mono text-[10px] font-medium uppercase tracking-wider bg-surface text-text-muted select-none'

// The anchor twin of secondaryButtonClass: display flex so the class's
// min-height applies (min-height is ignored on a bare inline element).
const emptyLinkClass = `${secondaryButtonClass} inline-flex items-center justify-center`

export default function BookmarksPage() {
  const { t } = useTranslation('bookmarks')
  const { calendarStartDay } = useUserPreferences()
  const summaryLookups = useBookmarkSummaryLookups()
  const isTouch = useIsTouch()

  const { data: bookmarks = [], isLoading } = useBookmarks()

  const moveMutation = useMoveBookmark()
  const visibilityMutation = useSetBookmarkVisibility()
  const deleteMutation = useDeleteBookmark()
  const undoMutation = useUndoBookmarkDelete()

  const [editing, setEditing] = useState<Bookmark | null>(null)
  // Touch replacement for the fine-pointer OverflowMenu: the row whose menu
  // is open, latched at click time (the list can refetch under an open
  // sheet).
  const [rowAction, setRowAction] = useState<Bookmark | null>(null)

  // Moves and the pin toggle are quiet on success (the refetched list and
  // the marker are the feedback); every error toasts with the server's own
  // message preferred over the translated fallback.
  const onQuietError = (error: unknown) => toast.error(getApiErrorMessage(error, t('updateFailed')))

  const move = (b: Bookmark, direction: 'up' | 'down') =>
    moveMutation.mutate({ id: b.id, direction }, { onError: onQuietError })

  const setPinned = (b: Bookmark, is_pinned: boolean) =>
    visibilityMutation.mutate({ id: b.id, is_pinned }, { onError: onQuietError })

  // Delete fires immediately - the notice is the Undo affordance, not a
  // confirm. The pre-delete id order is captured here, before the request,
  // so Undo can put the row back in its place.
  const requestDelete = (b: Bookmark) => {
    const orderIds = bookmarks.map((row) => row.id)
    deleteMutation.mutate(
      { bookmark: b, orderIds },
      {
        onSuccess: () => {
          const toastId = `bookmark-deleted-${b.id}`
          toast.success(
            <UndoToast
              message={t('deleted')}
              onUndo={() => {
                toast.dismiss(toastId)
                undoMutation.mutate(
                  { bookmark: b, orderIds },
                  { onError: (error) => toast.error(getApiErrorMessage(error, t('undoFailed'))) },
                )
              }}
            />,
            // Same window as the archive toast: long enough to read the
            // sentence, short enough that Undo stays honest about what it
            // can still reverse.
            { duration: 5000, id: toastId },
          )
        },
        onError: (error) => toast.error(getApiErrorMessage(error, t('deleteFailed'))),
      },
    )
  }

  // The row's summary in words: what the bookmark opens, filters resolved
  // to names, ids that no longer resolve reading as deleted. Budget and
  // account rows read their own denormalized names off the bookmark.
  const targetSummary = (b: Bookmark): string =>
    describeView(
      b.kind,
      b.params,
      {
        ...summaryLookups,
        budgetName: b.budget_name,
        accountName: b.account_name,
        currencyCode: b.currency_code,
      },
      t,
    )

  // One action set for both menu hosts (the anchored OverflowMenu on fine
  // pointers, the ActionSheet on touch). Move targets disable at the list
  // ends and while a move is in flight, so rapid picks cannot interleave;
  // the not-found arm (-1) covers a latched row the refetch already lost.
  const rowMenuActions = (b: Bookmark, index: number): ActionSheetAction[] => [
    { label: t('menuEdit'), icon: Pencil, onSelect: () => setEditing(b) },
    {
      label: b.is_pinned ? t('menuUnpin') : t('menuPin'),
      icon: b.is_pinned ? PinOff : Pin,
      onSelect: () => setPinned(b, !b.is_pinned),
    },
    {
      label: t('moveUp'),
      icon: ArrowUp,
      disabled: index <= 0 || moveMutation.isPending,
      onSelect: () => move(b, 'up'),
    },
    {
      label: t('moveDown'),
      icon: ArrowDown,
      disabled: index === -1 || index === bookmarks.length - 1 || moveMutation.isPending,
      onSelect: () => move(b, 'down'),
    },
    { label: t('menuDelete'), icon: Trash2, destructive: true, onSelect: () => requestDelete(b) },
  ]

  // One visible menu trigger per row: fine pointers open the anchored
  // OverflowMenu, touch opens the page's ActionSheet.
  const menuTrigger = (b: Bookmark, index: number) =>
    isTouch ? (
      <button
        type="button"
        onClick={() => setRowAction(b)}
        aria-label={t('rowMenuAria', { name: b.name })}
        className={OVERFLOW_TRIGGER_CLASS}
      >
        <MoreHorizontal size={16} strokeWidth={1.5} aria-hidden="true" />
      </button>
    ) : (
      <OverflowMenu label={t('rowMenuAria', { name: b.name })} actions={rowMenuActions(b, index)} />
    )

  // Move-at-ends state for the touch sheet's disabled rows (the
  // OverflowMenu rows read their own map index directly).
  const actionIndex = rowAction ? bookmarks.findIndex((b) => b.id === rowAction.id) : -1

  return (
    <div className="p-6 max-sm:p-0 max-w-4xl mx-auto">
      <PageHeader title={t('title')} showAccountActions />
      {/* Page context, not a navigation path - a line of its own under the
          header rather than a breadcrumb. Pulled back into the header row's
          bottom margin so it stays coupled to the title. */}
      <p className="text-sm text-text-muted -mt-4 mb-6 max-w-2xl">{t('pageDescription')}</p>

      {isLoading ? (
        <SkeletonRows count={4} rowClassName="h-12 w-full" />
      ) : bookmarks.length === 0 ? (
        <>
          <EmptyState
            icon={<BookmarkIcon size={48} strokeWidth={1.5} className="text-text-muted/30" />}
            heading={t('emptyTitle')}
            message={t('emptyMessage')}
          />
          <div className="flex flex-wrap justify-center gap-3">
            <Link to="/transactions" className={emptyLinkClass}>{t('emptyLinkTransactions')}</Link>
            <Link to="/planned" className={emptyLinkClass}>{t('emptyLinkPlanned')}</Link>
            <Link to="/budgets" className={emptyLinkClass}>{t('emptyLinkBudgets')}</Link>
          </div>
        </>
      ) : (
        <div className="border border-border rounded-sm bg-surface divide-y divide-border">
          {bookmarks.map((b, index) => (
            <div
              key={b.id}
              className="flex items-center gap-3 px-4 py-3 text-sm transition-colors hover:bg-surface-hover active:bg-surface-hover"
            >
              {/* The row's main body is the link: icon, name, summary and
                  the pinned marker all navigate to the saved view. The menu
                  trigger stays a sibling - interactive content inside an
                  anchor is invalid HTML. */}
              <Link
                to={bookmarkTargetPath(b, calendarStartDay)}
                state={bookmarkLinkState(b)}
                className="flex items-center gap-3 min-w-0 flex-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
              >
                {/* Leading tile: the colored glyph IS the color affordance
                    (no extra dot). */}
                <span className="h-6 w-6 border border-border rounded-none bg-surface flex items-center justify-center shrink-0">
                  <BookmarkGlyph bookmark={b} size={12} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-text truncate">{b.name}</span>
                  <span className="block text-[10px] font-mono text-text-muted truncate">{targetSummary(b)}</span>
                </span>
                {b.is_pinned && <span className={pinnedChipClass}>{t('pinned')}</span>}
              </Link>
              {menuTrigger(b, index)}
            </div>
          ))}
        </div>
      )}

      {/* Edit: mount-per-use (the modal's contract - the conditional render
          IS the open/close). key forces a remount if the edit target ever
          swaps while mounted; no nonce needed otherwise (the null gap
          between two opens always unmounts first). */}
      {editing && (
        <BookmarkFormModal
          key={editing.id}
          bookmark={editing}
          onClose={() => setEditing(null)}
        />
      )}

      {/* Touch host for a row's menu; the sheet closes before running an
          action, so edit/delete chain into the modal and the delete notice
          safely. The context line names the bookmark the menu acts on. */}
      <ActionSheet
        open={!!rowAction}
        onClose={() => setRowAction(null)}
        title={rowAction?.name}
        actions={rowAction ? rowMenuActions(rowAction, actionIndex) : []}
      />
    </div>
  )
}
