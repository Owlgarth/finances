import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import toast from 'react-hot-toast'
import { Pencil, Trash2 } from 'lucide-react'
import type { Tag } from '../../types'
import { useDeleteTag, useRenameTag, useTags } from '../../hooks/useTags'
import { usePermissions } from '../../hooks/usePermissions'
import { getApiErrorMessage } from '../../utils/errors'
import ConfirmDialog from '../common/ConfirmDialog'
import { iconButtonClass, inputClass, primaryButtonClass, secondaryButtonClass } from '../common/formStyles'
import { SkeletonRows } from '../common/Skeleton'

/** The name of one tag being edited in its own row. Mount-per-use: the row
 *  renders it only while the tag is edited, so it always starts from the
 *  stored name. */
function TagNameForm({ tag, onClose }: { tag: Tag; onClose: () => void }) {
  const { t } = useTranslation('settings')
  const rename = useRenameTag()
  const [name, setName] = useState(tag.name)
  const trimmed = name.trim()

  const save = () => {
    if (trimmed === tag.name) return onClose()
    rename.mutate(
      { tag, name: trimmed },
      {
        onSuccess: onClose,
        onError: (error) => toast.error(getApiErrorMessage(error, t('tags.renameFailed'))),
      },
    )
  }

  return (
    <form
      className="flex flex-wrap items-center gap-2 px-4 py-2"
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose()
      }}
    >
      <input
        type="text"
        value={name}
        maxLength={100}
        autoFocus
        onChange={(e) => setName(e.target.value)}
        aria-label={t('tags.nameAria', { name: tag.name })}
        className={`${inputClass} min-w-40 flex-1`}
      />
      <button type="button" onClick={onClose} className={secondaryButtonClass}>
        {t('tags.cancel')}
      </button>
      <button type="submit" disabled={trimmed === '' || rename.isPending} className={primaryButtonClass}>
        {t('tags.save')}
      </button>
    </form>
  )
}

/** The workspace's tags: open the transactions of one, rename it, delete it.
 *  New tags are made where they are used, in a transaction's tag field. */
export default function WorkspaceTagsSection() {
  const { t } = useTranslation('settings')
  const { canWrite } = usePermissions()
  const { data: tags, isLoading } = useTags()
  const remove = useDeleteTag()
  const [editingId, setEditingId] = useState<number | null>(null)
  const [deleting, setDeleting] = useState<Tag | null>(null)

  const confirmDelete = () => {
    if (!deleting) return
    remove.mutate(deleting, {
      onSuccess: () => toast.success(t('tags.deleted')),
      onError: (error) => toast.error(getApiErrorMessage(error, t('tags.deleteFailed'))),
      onSettled: () => setDeleting(null),
    })
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-text-muted">{t('tags.intro')}</p>
      {isLoading ? (
        <SkeletonRows count={3} rowClassName="h-10 w-full" />
      ) : !tags || tags.length === 0 ? (
        <p className="rounded-sm border border-border bg-surface px-4 py-6 text-center text-sm text-text-muted">
          {t('tags.empty')}
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-sm border border-border bg-surface">
          {tags.map((tag) => (
            <li key={tag.id}>
              {editingId === tag.id ? (
                <TagNameForm tag={tag} onClose={() => setEditingId(null)} />
              ) : (
                <div className="flex items-center gap-2 px-4 py-1.5 text-sm">
                  <Link
                    to={`/transactions?tag=${tag.id}&from=&to=`}
                    className="min-w-0 flex-1 truncate py-1.5 text-text hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                  >
                    {tag.name}
                  </Link>
                  {canWrite && (
                    <>
                      <button
                        type="button"
                        onClick={() => setEditingId(tag.id)}
                        aria-label={t('tags.renameAria', { name: tag.name })}
                        className={iconButtonClass}
                      >
                        <Pencil size={14} strokeWidth={1.5} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleting(tag)}
                        aria-label={t('tags.deleteAria', { name: tag.name })}
                        className={iconButtonClass}
                      >
                        <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        isOpen={deleting !== null}
        title={t('tags.deleteTitle')}
        message={t('tags.deleteMessage', { name: deleting?.name })}
        isPending={remove.isPending}
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  )
}
