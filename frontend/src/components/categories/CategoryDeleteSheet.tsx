import { useMutation, useQuery } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { budgetsApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import type { Category } from '../../types'
import { formatAmount } from '../../utils/format'
import { getApiErrorMessage } from '../../utils/errors'
import Modal from '../common/Modal'
import { secondaryButtonClass, solidNegativeButtonClass } from '../common/formStyles'

interface CategoryDeleteSheetProps {
  budgetId: number
  /** The category being deleted: named by the title. */
  category: Category
  /** Whether the merge hand-off has anywhere to go (an ACTIVE category
      other than this one exists). The sheet never fetches the category
      list, so the caller decides; without a target the "Move them to..."
      choice is hidden - offering it would open the merge sheet with an
      empty Select. */
  hasMoveTargets: boolean
  /** The "Move them to..." hand-off: the caller closes this sheet and
      opens the merge sheet with this category as the source, so the rows
      land in a picked category instead of going uncategorized. */
  onMoveThemTo: () => void
  /** Runs once the delete succeeded, before the sheet closes: the caller
      owns the aftermath (the shared category invalidations and the
      toast). Failures stay here - the sheet stays open and the server's
      sentence arrives as a toast. */
  onDeleted: () => void
  onClose: () => void
}

/** Join count phrases into one list clause ("2 transactions, 1 item and
 *  3 rules"): comma separators between the phrases, the translated
 *  connector before the last one. The phrases carry the plural grammar;
 *  the join itself is list punctuation, so it stays out of the catalogs.
 *  Same helper as the merge sheet's - second consumer, extract at the
 *  third. */
function joinWithAnd(parts: string[], and: string): string {
  if (parts.length === 0) return ''
  if (parts.length === 1) return parts[0]
  return `${parts.slice(0, -1).join(', ')} ${and} ${parts[parts.length - 1]}`
}

/**
 * The category delete sheet (a category row menu's Delete): shows what the
 * delete does to the category's rows and planned amounts before the
 * destructive button enables, with a hand-off to the merge sheet for
 * keeping the rows inside another category. Mount-per-use modal shape
 * (like the merge sheet): the caller renders it only while a category is
 * latched, so the usage query re-seeds on every open with zero
 * open-effects.
 */
export default function CategoryDeleteSheet({ budgetId, category, hasMoveTargets, onMoveThemTo, onDeleted, onClose }: CategoryDeleteSheetProps) {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('budgets')

  // What the delete would touch. Mounted only while the sheet is open, so
  // the fetch runs once per open session.
  const { data: usage } = useQuery({
    queryKey: wsKey(workspace?.id, ['category-usage', budgetId, category.id]),
    queryFn: () => budgetsApi.categoryUsage(budgetId, category.id),
  })

  const deleteCategory = useMutation({
    mutationFn: () => budgetsApi.deleteCategory(budgetId, category.id),
    onSuccess: () => onDeleted(),
    onError: (error) => toast.error(getApiErrorMessage(error, t('detail.catDeleteFailed'))),
  })

  // Unused = no row of any family and no planned amount: the delete is a
  // plain confirmation. The planned halves sum into one count, exactly
  // like the merge sheet's sentence.
  const isUnused =
    usage != null &&
    usage.transactions_count === 0 &&
    usage.items_count === 0 &&
    usage.pending_planned_count === 0 &&
    usage.done_planned_count === 0 &&
    usage.recurring_count === 0 &&
    usage.plans.length === 0

  const countPhrases = usage
    ? [
        t('detail.mergeCountTransactions', { count: usage.transactions_count }),
        t('detail.mergeCountItems', { count: usage.items_count }),
        t('detail.mergeCountPlanned', { count: usage.pending_planned_count + usage.done_planned_count }),
        t('detail.mergeCountRecurring', { count: usage.recurring_count }),
      ]
    : []
  const usageSentence =
    usage && !isUnused
      ? t('detail.deleteCatUsageTail', { list: joinWithAnd(countPhrases, t('detail.mergeListAnd')) })
      : null

  const confirmLabel =
    usage == null || isUnused
      ? t('detail.rowDelete')
      : t('detail.deleteLeaveConfirm', { count: usage.transactions_count })

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      className="p-6"
      title={t('detail.deleteTitle', { name: category.name })}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButtonClass}>
            {t('detail.cancel')}
          </button>
          <button
            type="button"
            onClick={() => deleteCategory.mutate()}
            disabled={usage == null || deleteCategory.isPending}
            className={solidNegativeButtonClass}
          >
            {confirmLabel}
          </button>
        </div>
      }
    >
      {usage == null ? (
        /* Counts not in yet: the destructive button stays disabled - the
            sheet never enables a delete whose outcome it has not shown. */
        <div className="h-4 bg-surface-muted rounded-sm animate-pulse mb-4" />
      ) : isUnused ? (
        <p className="text-sm text-text mb-4">{t('detail.deleteCatIrreversible')}</p>
      ) : (
        <>
          <p className="text-sm text-text mb-3">{usageSentence}</p>
          {hasMoveTargets && (
            <button type="button" onClick={onMoveThemTo} className={`${secondaryButtonClass} w-full mb-3`}>
              {t('detail.deleteChoiceMerge')}
            </button>
          )}
          {usage.plans.length > 0 && (
            /* These plans cascade away with the category - one line per
                (period, currency), amounts in the line's currency. */
            <div className="border border-border rounded-sm p-3 mb-3">
              <p className="text-xs text-text-muted mb-1.5">{t('detail.deletePlansHeading')}</p>
              <div className="space-y-0.5">
                {usage.plans.map((line) => (
                  <p
                    key={`${line.period_name}-${line.currency_code}`}
                    className="font-mono text-xs text-text-muted"
                  >
                    {t('detail.deletePlanLine', {
                      period: line.period_name,
                      amount: formatAmount(line.amount, line.currency_code),
                    })}
                  </p>
                ))}
              </div>
            </div>
          )}
          <p className="text-xs text-text-muted mb-4">{t('detail.deleteCatIrreversible')}</p>
        </>
      )}
    </Modal>
  )
}
