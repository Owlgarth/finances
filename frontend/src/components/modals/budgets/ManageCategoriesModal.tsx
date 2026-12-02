import { useCallback, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { AlertCircle, Archive, ChevronDown, ChevronUp, Merge, Pencil, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { budgetsApi, transactionsApi } from '../../../api/client'
import type { Category } from '../../../types'
import { useIsTouch } from '../../../hooks/useBreakpoint'
import { getApiErrorMessage } from '../../../utils/errors'
import { tappableProps } from '../../../utils/tappable'
import Modal from '../../common/Modal'
import Select from '../../common/Select'
import ActionSheet from '../../common/ActionSheet'
import ConfirmDialog from '../../common/ConfirmDialog'
import ArchivedBadge from '../../common/ArchivedBadge'
import IconColorPicker, { recordGlyph } from '../../common/IconColorPicker'
import UndoToast from '../../common/UndoToast'
import { controlHeightClass, inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../../common/formStyles'

interface Props {
  budgetId: number
  onClose: () => void
}

// Adjacent icon buttons: pointer-coarse 44px floors with a negative vertical
// margin so the row height stays put while the neighbors stay flush (the
// bookmarks page's reorder idiom). NOT .touch-hit - its expanded absolute
// hit area would overlap the neighboring chevron button.
const chevronButtonClass =
  'flex items-center justify-center p-1.5 rounded-none pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] pointer-coarse:-my-2 ' +
  'text-text-muted hover:text-text hover:bg-surface-hover transition-colors disabled:opacity-30 disabled:cursor-not-allowed ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

/**
 * Rename / reorder / archive / merge / delete manager for a budget's
 * categories (archive-first: delete is offered only on already-archived
 * rows). Mount-per-use: the caller renders this component ONLY while it is
 * open - the conditional render IS the open/close mechanism, and the
 * remount resets every per-session state (merge target, pending dialogs)
 * with zero open-effects.
 */
export default function ManageCategoriesModal({ budgetId, onClose }: Props) {
  const { t } = useTranslation('budgets')
  const queryClient = useQueryClient()
  const isTouch = useIsTouch()

  // Archived-inclusive list under its own key; the ['categories', budgetId]
  // prefix invalidation below covers both this [..., 'all'] key and the
  // page's active-only key.
  const { data: categories = [], isLoading, isError } = useQuery({
    queryKey: ['categories', budgetId, 'all'],
    queryFn: () => budgetsApi.listCategories(budgetId, true),
  })

  // Merge flow: the row's category is the SOURCE (deleted); the Select picks
  // the target that keeps the history. Target resets on every open.
  const [merging, setMerging] = useState<Category | null>(null)
  const [mergeTargetId, setMergeTargetId] = useState<number | null>(null)

  // Delete flow: the confirm states the live transaction count so "become
  // uncategorized" is an informed decision.
  const [deleting, setDeleting] = useState<Category | null>(null)
  const { data: countData } = useQuery({
    // Nested under the transactions family prefix so the shared
    // ['transactions'] invalidation refetches it with everything else.
    queryKey: ['transactions', 'count', deleting?.id],
    queryFn: () => transactionsApi.getAll({ category_id: [deleting!.id], page: 1, page_size: 1 }),
    enabled: !!deleting,
    staleTime: 30_000,
  })
  const deleteCount = countData?.total

  // Touch replacement for the hover-revealed row actions.
  const [rowAction, setRowAction] = useState<Category | null>(null)

  // Rename flow: the row's category. The opener seeds the draft with the
  // stored name (and the stored icon/color), so every open starts from it.
  const [renaming, setRenaming] = useState<Category | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameIcon, setRenameIcon] = useState<string | null>(null)
  const [renameColor, setRenameColor] = useState<string | null>(null)
  const [renameError, setRenameError] = useState<string | null>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)

  // A category state change ripples into the ledger, every category picker,
  // transaction/planned rows and reports - one shared invalidation set.
  const invalidateCategories = () => {
    queryClient.invalidateQueries({ queryKey: ['categories', budgetId] })
    queryClient.invalidateQueries({ queryKey: ['workspace-categories'] })
    queryClient.invalidateQueries({ queryKey: ['budget-summary', budgetId] })
    queryClient.invalidateQueries({ queryKey: ['budget-history', budgetId] })
    queryClient.invalidateQueries({ queryKey: ['transactions'] })
    queryClient.invalidateQueries({ queryKey: ['planned'] })
  }

  // Reversible, so no confirm - same shape as the accounts archive.
  const archiveMutation = useMutation({
    mutationFn: ({ id, archived }: { id: number; archived: boolean; undo?: boolean }) =>
      budgetsApi.setCategoryArchive(budgetId, id, archived),
    onSuccess: (_category, { id, archived, undo }) => {
      invalidateCategories()
      if (archived) {
        // Same window, id derivation and dismissal as the account archive
        // toast (pages/AccountPage.tsx).
        const toastId = `category-archived-${id}`
        toast.success(
          <UndoToast
            message={t('manageCategories.categoryArchived')}
            onUndo={() => {
              toast.dismiss(toastId)
              archiveMutation.mutate({ id, archived: false, undo: true })
            }}
          />,
          { duration: 5000, id: toastId },
        )
        return
      }
      if (!undo) toast.success(t('manageCategories.categoryUnarchived'))
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('manageCategories.updateFailed'))),
  })

  const mergeMutation = useMutation({
    mutationFn: ({ targetId, sourceId }: { targetId: number; sourceId: number }) =>
      budgetsApi.mergeCategory(budgetId, targetId, sourceId),
    onSuccess: () => {
      invalidateCategories()
      toast.success(t('manageCategories.merged'))
      setMerging(null)
      setMergeTargetId(null)
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('manageCategories.mergeFailed'))),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: number) => budgetsApi.deleteCategory(budgetId, id),
    onSuccess: () => {
      invalidateCategories()
      toast.success(t('manageCategories.deleted'))
      setDeleting(null)
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, t('manageCategories.deleteFailed')))
      setDeleting(null)
    },
  })

  const renameMutation = useMutation({
    mutationFn: ({ id, name, icon, color }: { id: number; name: string; icon: string | null; color: string | null }) =>
      budgetsApi.updateCategory(budgetId, id, { name, icon, color }),
    onSuccess: () => {
      invalidateCategories()
      toast.success(t('manageCategories.renamed'))
      setRenaming(null)
    },
    // One field, so the prompt owns its error display: the server's
    // sentence goes under the input and focus returns to it. No toast.
    onError: (error) => {
      setRenameError(getApiErrorMessage(error, t('manageCategories.renameFailed')))
      nameInputRef.current?.focus()
    },
  })

  // Reordering is quiet on success - the refetched list IS the feedback.
  const moveMutation = useMutation({
    mutationFn: ({ id, direction }: { id: number; direction: 'up' | 'down' }) =>
      budgetsApi.moveCategory(budgetId, id, direction),
    onSuccess: () => invalidateCategories(),
    onError: (error) => toast.error(getApiErrorMessage(error, t('manageCategories.updateFailed'))),
  })

  const move = (category: Category, direction: 'up' | 'down') =>
    moveMutation.mutate({ id: category.id, direction })

  const active = categories.filter((c) => !c.is_archived)
  const archived = categories.filter((c) => c.is_archived)

  const openMerge = (category: Category) => {
    setMergeTargetId(null)
    setMerging(category)
  }

  // The stored name is already stripped, and the server treats a case-only
  // change as a real rename, so the compare is exact. The appearance pair
  // joins the unchanged check: the prompt saves all three fields together,
  // so an icon-only or color-only change must still enable Save.
  const trimmedRename = renameDraft.trim()
  const renameUnchanged =
    renaming !== null &&
    trimmedRename === renaming.name &&
    renameIcon === (renaming.icon ?? null) &&
    renameColor === (renaming.color ?? null)

  const openRename = (category: Category) => {
    setRenameDraft(category.name)
    setRenameIcon(category.icon ?? null)
    setRenameColor(category.color ?? null)
    setRenameError(null)
    setRenaming(category)
  }

  const closeRename = () => setRenaming(null)

  const handleSubmitRename = (e: React.FormEvent) => {
    e.preventDefault()
    if (renameMutation.isPending || renaming === null || trimmedRename === '' || renameUnchanged) return
    renameMutation.mutate({ id: renaming.id, name: trimmedRename, icon: renameIcon, color: renameColor })
  }

  // The overlay hook focuses its panel right after mount and keeps whatever
  // was focused before as the element to restore on close. An autofocus
  // attribute would run first and make this input that element, so the
  // focus comes one macrotask later, after the hook has captured the
  // trigger. The callback identity is stable on purpose: an inline one
  // re-attaches on every render and would re-select the whole text after
  // each keystroke. The prompt has one field, so the keyboard is wanted
  // on touch too, unlike the forms that autofocus only under a fine pointer.
  const attachNameInput = useCallback((el: HTMLInputElement | null) => {
    nameInputRef.current = el
    if (el) setTimeout(() => { el.focus(); el.select() }, 0)
  }, [])

  const sectionHeaderClass = 'text-[9px] font-mono uppercase tracking-widest text-text-muted mb-2'

  const renderRow = (category: Category, index: number) => (
    <div
      key={category.id}
      {...(isTouch ? tappableProps(() => setRowAction(category)) : {})}
      className={`group flex items-center justify-between gap-2 px-3 ${controlHeightClass} ${
        isTouch ? 'active:bg-surface-hover transition-colors cursor-pointer' : ''
      }`}
    >
      {/* The glyph sits OUTSIDE the truncating span: an inline child of a
          truncate element can be ellipsized away with the text it precedes. */}
      <span className="flex items-center gap-2 min-w-0">
        {recordGlyph(category)}
        <span className={`text-sm truncate ${category.is_archived ? 'text-text-muted' : 'font-medium text-text'}`}>
          {category.name}
        </span>
      </span>
      <span className="flex items-center gap-2 shrink-0">
        {/* Reordering belongs to ACTIVE rows only (archived rows have no
            order). Chevron pair shows on fine pointers without a hover
            gate - nothing about reordering should depend on hover; on
            touch the row's action sheet carries the same moves instead. */}
        {!isTouch && !category.is_archived && (
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => move(category, 'up')}
              disabled={index === 0}
              title={t('manageCategories.moveUpAria', { name: category.name })}
              aria-label={t('manageCategories.moveUpAria', { name: category.name })}
              className={chevronButtonClass}
            >
              <ChevronUp size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => move(category, 'down')}
              disabled={index === active.length - 1}
              title={t('manageCategories.moveDownAria', { name: category.name })}
              aria-label={t('manageCategories.moveDownAria', { name: category.name })}
              className={chevronButtonClass}
            >
              <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        )}
        {category.is_archived && (
          <ArchivedBadge />
        )}
        {/* Hover actions are pointer-fine only - row tap opens the sheet on
            touch (invisible opacity-0 buttons would still intercept taps). */}
        {!isTouch && (
          <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
            <button
              type="button"
              onClick={() => openRename(category)}
              title={t('manageCategories.rename')}
              aria-label={t('manageCategories.renameAria', { name: category.name })}
              className="text-text-muted hover:text-text p-1"
            >
              <Pencil size={14} />
            </button>
            <button
              type="button"
              onClick={() => archiveMutation.mutate({ id: category.id, archived: !category.is_archived })}
              title={category.is_archived ? t('manageCategories.unarchive') : t('manageCategories.archive')}
              aria-label={category.is_archived ? t('manageCategories.unarchiveAria', { name: category.name }) : t('manageCategories.archiveAria', { name: category.name })}
              className="text-text-muted hover:text-text p-1"
            >
              <Archive size={14} />
            </button>
            <button
              type="button"
              onClick={() => openMerge(category)}
              title={t('manageCategories.mergeInto')}
              aria-label={t('manageCategories.mergeAria', { name: category.name })}
              className="text-text-muted hover:text-text p-1"
            >
              <Merge size={14} />
            </button>
            {category.is_archived && (
              <button
                type="button"
                onClick={() => setDeleting(category)}
                title={t('manageCategories.delete')}
                aria-label={t('manageCategories.deleteAria', { name: category.name })}
                className="text-text-muted hover:text-negative p-1"
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
        )}
      </span>
    </div>
  )

  // Move-at-ends state for the sheet's move entries (the row chevrons read
  // their map index directly). Archived rows have no order, so the moves
  // are absent for them outright.
  const activeIndex = rowAction && !rowAction.is_archived ? active.findIndex((c) => c.id === rowAction.id) : -1

  return (
    <>
      <Modal open onClose={onClose} size="md" className="p-6 max-h-[90vh] overflow-y-auto" title={t('manageCategories.title')}>
        {isLoading ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-8 bg-surface-muted rounded-sm animate-pulse" />
            ))}
          </div>
        ) : isError ? (
          <p className="text-sm text-text-muted">{t('manageCategories.loadFailed')}</p>
        ) : (
          <div className="space-y-4">
            <section aria-label={t('manageCategories.activeSectionAria')}>
              <h3 className={sectionHeaderClass}>{t('manageCategories.activeSection')}</h3>
              <div className="border border-border rounded-sm divide-y divide-border">
                {active.length > 0 ? (
                  active.map(renderRow)
                ) : (
                  <p className="px-3 py-3 text-sm text-text-muted">{t('manageCategories.noCategories')}</p>
                )}
              </div>
            </section>
            {archived.length > 0 && (
              <section aria-label={t('manageCategories.archivedSectionAria')}>
                <h3 className={sectionHeaderClass}>{t('manageCategories.archivedSection')}</h3>
                <div className="border border-border rounded-sm divide-y divide-border">
                  {archived.map(renderRow)}
                </div>
              </section>
            )}
          </div>
        )}
      </Modal>

      {/* Nested overlays render AFTER the outer modal so DOM order stacks
          them above it (both sit at z-modal) and Escape unwinds top-first. */}
      {merging && (
        <Modal open onClose={() => setMerging(null)} size="sm" className="p-6" title={t('manageCategories.mergeTitle', { name: merging.name })}>
          <p className="text-xs text-text-muted -mt-3 mb-4">
            {t('manageCategories.mergeBody', { name: merging.name })}
          </p>
          <div className="mb-4">
            <label className={labelClass}>{t('manageCategories.mergeTargetLabel')}</label>
            <Select
              value={mergeTargetId}
              onChange={setMergeTargetId}
              options={active
                .filter((c) => c.id !== merging.id)
                .map((c) => ({ value: c.id, label: c.name, leading: recordGlyph(c) }))}
              placeholder={t('manageCategories.selectCategoryPlaceholder')}
              aria-label={t('manageCategories.mergeTargetAria')}
              className="w-full"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setMerging(null)} className={secondaryButtonClass}>
              {t('manageCategories.cancel')}
            </button>
            <button
              type="button"
              onClick={() => { if (mergeTargetId != null) mergeMutation.mutate({ targetId: mergeTargetId, sourceId: merging.id }) }}
              disabled={mergeTargetId == null || mergeMutation.isPending}
              className={primaryButtonClass}
            >
              {mergeMutation.isPending ? t('manageCategories.merging') : t('manageCategories.merge')}
            </button>
          </div>
        </Modal>
      )}

      {renaming && (
        <Modal open onClose={closeRename} size="sm" className="p-6" title={t('manageCategories.renameTitle')}>
          <form onSubmit={handleSubmitRename}>
            <div>
              <label htmlFor="category-rename-name" className={labelClass}>
                {t('manageCategories.renameLabel')} <span className="text-negative">*</span>
              </label>
              <input
                id="category-rename-name"
                type="text"
                value={renameDraft}
                onChange={(e) => {
                  setRenameDraft(e.target.value)
                  if (renameError) setRenameError(null)
                }}
                maxLength={100}
                ref={attachNameInput}
                className={`${inputClass} ${renameError ? 'bg-negative-bg border-negative ring-1 ring-negative' : ''}`}
              />
              {renameError && (
                <div role="alert" className="mt-1 flex items-center gap-1 text-[11px] text-negative font-medium">
                  <AlertCircle size={12} className="shrink-0" />
                  <span>{renameError}</span>
                </div>
              )}
            </div>
            <IconColorPicker
              icon={renameIcon}
              color={renameColor}
              name={renameDraft}
              onChange={(next) => { setRenameIcon(next.icon); setRenameColor(next.color) }}
            />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={closeRename} className={secondaryButtonClass}>
                {t('manageCategories.cancel')}
              </button>
              <button
                type="submit"
                disabled={renameMutation.isPending || trimmedRename === '' || renameUnchanged}
                className={primaryButtonClass}
              >
                {renameMutation.isPending ? t('manageCategories.renameSaving') : t('manageCategories.rename')}
              </button>
            </div>
          </form>
        </Modal>
      )}

      <ConfirmDialog
        isOpen={!!deleting}
        title={t('manageCategories.deleteDialog.title')}
        message={deleteCount == null
          ? t('manageCategories.deleteDialog.countingMessage', { name: deleting?.name })
          : t('manageCategories.deleteDialog.message', { name: deleting?.name, count: deleteCount })}
        onConfirm={() => deleting && deleteMutation.mutate(deleting.id)}
        onCancel={() => setDeleting(null)}
        isPending={deleteMutation.isPending}
      />

      <ActionSheet
        open={!!rowAction}
        onClose={() => setRowAction(null)}
        title={rowAction?.name}
        actions={rowAction ? [
          ...(rowAction.is_archived
            ? []
            : [
                { label: t('manageCategories.moveUp'), icon: ChevronUp, disabled: activeIndex === 0, onSelect: () => move(rowAction, 'up') },
                { label: t('manageCategories.moveDown'), icon: ChevronDown, disabled: activeIndex === active.length - 1, onSelect: () => move(rowAction, 'down') },
              ]),
          { label: t('manageCategories.rename'), icon: Pencil, onSelect: () => openRename(rowAction) },
          {
            label: rowAction.is_archived ? t('manageCategories.unarchive') : t('manageCategories.archive'),
            icon: Archive,
            onSelect: () => archiveMutation.mutate({ id: rowAction.id, archived: !rowAction.is_archived }),
          },
          { label: t('manageCategories.mergeInto'), icon: Merge, onSelect: () => openMerge(rowAction) },
          ...(rowAction.is_archived
            ? [{ label: t('manageCategories.delete'), icon: Trash2, destructive: true, onSelect: () => setDeleting(rowAction) }]
            : []),
        ] : []}
      />
    </>
  )
}
