import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowRight } from 'lucide-react'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { budgetsApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import type { Category, CategoryMergeResult } from '../../types'
import { formatAmount } from '../../utils/format'
import { getApiErrorMessage } from '../../utils/errors'
import Modal from '../common/Modal'
import Select from '../common/Select'
import { recordGlyph } from '../common/IconColorPicker'
import { labelClass, primaryButtonClass, secondaryButtonClass } from '../common/formStyles'

interface CategoryMergeSheetProps {
  budgetId: number
  /** The category that goes away: named by the title, excluded from the
      targets, and the owner of every row the merge re-points. */
  source: Category
  /** The budget's other ACTIVE categories - the only legal targets
      (archived ones stay out of the choice). */
  targets: Category[]
  /** Runs once the merge succeeded, before the sheet closes: the caller
      owns the aftermath (the shared category invalidations and the undo
      notice). Failures stay here - the sheet stays open and the server's
      sentence arrives as a toast, so the target can be changed. */
  onMerged: (result: CategoryMergeResult, source: Category) => void
  onClose: () => void
}

/** Join count phrases into one list clause ("2 transactions, 1 item and
 *  3 rules"): comma separators between the phrases, the translated
 *  connector before the last one. The phrases carry the plural grammar;
 *  the join itself is list punctuation, so it stays out of the catalogs. */
function joinWithAnd(parts: string[], and: string): string {
  if (parts.length === 0) return ''
  if (parts.length === 1) return parts[0]
  return `${parts.slice(0, -1).join(', ')} ${and} ${parts[parts.length - 1]}`
}

/**
 * The category merge sheet (a category row menu's "Merge into"): pick the
 * category that keeps the history, see what the merge would move, confirm.
 * Mount-per-use modal shape (like the page's rename prompt): the caller
 * renders it only while a source category is latched, so the target
 * selection and the preview re-seed on every open with zero open-effects.
 */
export default function CategoryMergeSheet({ budgetId, source, targets, onMerged, onClose }: CategoryMergeSheetProps) {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('budgets')
  const [targetId, setTargetId] = useState<number | null>(null)
  // Settled once the merge succeeds: the preview query disables and the
  // confirm button stays disabled, so a settled sheet is inert even if a
  // render lands before the caller's close - no further fetch of the
  // just-deleted source is possible from this component.
  const [merged, setMerged] = useState(false)
  const target = targets.find((c) => c.id === targetId) ?? null

  // Live preview of what the merge would move; the endpoint validates the
  // same same-budget, never-itself rules the merge does. The key sits
  // OUTSIDE the ['categories', budgetId] family on purpose: the caller's
  // shared category invalidations run while this sheet is still mounted,
  // right after a merge deleted the source - if the preview sat under
  // that family, the sweep would refetch it for the just-deleted source,
  // whose endpoint 404s once it is gone. Freshness instead comes from
  // staleTime 0 (the app default is 5 minutes): every fresh mount and
  // every enabled flip sees stale data and refetches, so a reopened
  // sheet never reads a stale preview through the cache. No previous-data
  // keeping: while a new target's preview loads, the old
  // target's numbers must not render (the confirm button disables on the
  // switch until the numbers for the new target are in).
  const { data: preview } = useQuery({
    queryKey: wsKey(workspace?.id, ['category-merge-preview', budgetId, source.id, targetId]),
    queryFn: () => budgetsApi.categoryMergePreview(budgetId, source.id, targetId!),
    enabled: targetId != null && !merged,
    staleTime: 0,
  })

  const merge = useMutation({
    // Argument order matters: the first id is the target that keeps
    // everything (the URL's category), the second is the source going away
    // (the request body) - the same direction the preview above describes.
    mutationFn: (id: number) => budgetsApi.mergeCategory(budgetId, id, source.id),
    onSuccess: (result) => {
      setMerged(true)
      // Synchronous hand-off: the preview key sits outside the categories
      // family, so the caller's invalidations can never match it - there
      // is nothing to race, and no deferral can lose to React's scheduler.
      onMerged(result, source)
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('detail.mergeFailed'))),
  })

  // The preview sentence: one pluralized phrase per moved-row family, the
  // planned items shown as one count (their pending and done halves sum).
  // Both consts exist only for a loaded preview, so every number rendered
  // belongs to the target currently picked.
  const previewCounts = preview
    ? [
        t('detail.mergeCountTransactions', { count: preview.transactions_count }),
        t('detail.mergeCountItems', { count: preview.items_count }),
        t('detail.mergeCountPlanned', { count: preview.pending_planned_count + preview.done_planned_count }),
        t('detail.mergeCountRecurring', { count: preview.recurring_count }),
      ]
    : null
  const previewLines = preview?.plan_lines ?? null

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      className="p-6"
      title={t('detail.mergeTitle', { name: source.name })}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButtonClass}>
            {t('detail.cancel')}
          </button>
          <button
            type="button"
            onClick={() => { if (targetId != null) merge.mutate(targetId) }}
            disabled={targetId == null || preview == null || merged || merge.isPending}
            className={primaryButtonClass}
          >
            {merge.isPending
              ? t('detail.merging')
              : target
                ? t('detail.mergeInto', { name: target.name })
                : t('detail.merge')}
          </button>
        </div>
      }
    >
      <div className="mb-4">
        <label className={labelClass}>{t('detail.mergeTargetLabel')}</label>
        <Select
          value={targetId}
          onChange={setTargetId}
          options={targets.map((c) => ({ value: c.id, label: c.name, leading: recordGlyph(c) }))}
          placeholder={t('detail.selectCategoryPlaceholder')}
          aria-label={t('detail.mergeTargetAria')}
          searchable
          className="w-full"
        />
      </div>
      {target && (
        /* The flow line names both ends of the merge; the preview sentence
            repeats them, so this line stays out of the accessible tree. */
        <div className="mb-3 flex items-center gap-2 min-w-0" aria-hidden="true">
          <span className="flex-1 min-w-0 truncate bg-surface-muted border border-border rounded-sm px-2 py-1 text-sm text-text-muted">
            {source.name}
          </span>
          <ArrowRight size={14} strokeWidth={1.5} className="shrink-0 text-text-muted" />
          <span className="flex-1 min-w-0 truncate bg-surface-muted border border-border rounded-sm px-2 py-1 text-sm text-text">
            {target.name}
          </span>
        </div>
      )}
      {targetId != null && (
        <div className="border border-border rounded-sm p-3 space-y-1.5 mb-4">
          {previewCounts && previewLines && target ? (
            <>
              <p className="text-sm text-text">
                {t('detail.mergePreviewTail', {
                  list: joinWithAnd(previewCounts, t('detail.mergeListAnd')),
                  name: target.name,
                })}
              </p>
              {previewLines.length > 0 && (
                /* One row per (period, currency) the merge sums or moves:
                    source + target = total, amounts in the line's currency. */
                <div className="space-y-0.5 pt-1.5 border-t border-border">
                  {previewLines.map((line) => (
                    <p
                      key={`${line.period_name}-${line.currency_code}`}
                      className="font-mono text-xs text-text-muted"
                    >
                      {t('detail.mergePlanLine', {
                        period: line.period_name,
                        source: formatAmount(line.source_amount, line.currency_code),
                        target: formatAmount(line.target_amount, line.currency_code),
                        total: formatAmount(line.total_amount, line.currency_code),
                      })}
                    </p>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="h-4 bg-surface-muted rounded-sm animate-pulse" />
          )}
        </div>
      )}
    </Modal>
  )
}
