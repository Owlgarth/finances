import { useTranslation } from 'react-i18next'
import { Ban, Check, Copy, Pencil, Repeat, SlidersHorizontal, Trash2 } from 'lucide-react'
import type { PlannedTransaction } from '../../types'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { useMultiCurrency } from '../../hooks/useDomain'
import { usePermissions } from '../../hooks/usePermissions'
import { signedAmountClass, TYPE_SUFFIX } from '../../utils/amountStyle'
import { accountText } from '../../utils/transferSide'
import { formatAmount, formatWeekdayDate, subtractAmounts } from '../../utils/format'
import { stopActivationKeys, tappableProps } from '../../utils/tappable'
import type { ActionSheetAction } from '../common/ActionSheet'
import OverflowMenu from '../common/OverflowMenu'
import SwipeRow from '../common/SwipeRow'
import { controlHeightClass, secondaryButtonClass } from '../common/formStyles'
import PlannedStatusChip from '../transactions/PlannedStatusChip'

// The row's one-tap check: the shared control height constant interpolated
// whole (the fine-pointer base plus the coarse floor), a coarse WIDTH floor
// beside it - the height constant sets no width - and the compact-density
// override matching the ledger rows' ROW_FLOOR (compact density compresses
// the row to 32px, so a 44px control would poke out of it).
const CHECK_BUTTON_CLASS =
  'shrink-0 flex items-center justify-center rounded-full border border-border text-positive hover:bg-surface-hover transition-colors ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ' +
  `${controlHeightClass} pointer-coarse:min-w-[44px] ` +
  'density-compact:min-h-8 density-compact:min-w-8 ' +
  'disabled:opacity-50 disabled:cursor-not-allowed'

interface PlannedRowProps {
  planned: PlannedTransaction
  /** The record panel is open for this row (desktop selection highlight). */
  selected: boolean
  /** True while a payment mutation runs: the one-tap controls disable. */
  paymentPending: boolean
  onOpen: (planned: PlannedTransaction) => void
  onMarkPaid: (planned: PlannedTransaction) => void
  onOpenPay: (planned: PlannedTransaction) => void
  onCopy: (planned: PlannedTransaction) => void
  onSkip: (planned: PlannedTransaction) => void
  onMakeRecurring: (planned: PlannedTransaction) => void
  onDelete: (planned: PlannedTransaction) => void
}

/** One planned list row. Fine pointers get an always-visible "Mark as paid"
 *  button and a More menu (nothing hides behind hover); coarse pointers get
 *  a check button at the row's start, the row tap to open, and the swipe
 *  tray ("Paid differently" + Delete). A paid row shows what its
 *  transaction booked - amount, date, account and category - with the
 *  planned amount as a muted note when it differed; an overdue row colors
 *  its date with the warning text token. */
export default function PlannedRow({
  planned,
  selected,
  paymentPending,
  onOpen,
  onMarkPaid,
  onOpenPay,
  onCopy,
  onSkip,
  onMakeRecurring,
  onDelete,
}: PlannedRowProps) {
  const { t } = useTranslation('planned')
  const { canWrite } = usePermissions()
  const isTouch = useIsTouch()
  const multiCurrency = useMultiCurrency()

  const pending = planned.status === 'pending'
  // What actually booked is the truth on a paid row; the planned values are
  // the fallback while unpaid (or once the linked transaction is gone).
  const displayDate = planned.paid_date ?? planned.planned_date
  const displayCategory = planned.paid_category ?? planned.category
  const displayAccountName = accountText({ ...planned, account_name: planned.paid_account_name ?? planned.account_name })
  const displayAmount = planned.paid_amount ?? planned.amount
  const displayCurrency = planned.paid_currency_code ?? planned.currency_code
  // What booked differs from the plan in amount or currency, and the note
  // under the paid amount names the planned one with its code (the code
  // rides along even where only one currency is enabled: the two amounts
  // must read apart). Exact cents, like the record: comparing the strings
  // would call "100.0" and "100.00" different amounts.
  const paidDiffers =
    planned.paid_amount != null &&
    (planned.paid_currency_code !== planned.currency_code || subtractAmounts(planned.paid_amount, planned.amount) !== '0.00')
  const dateClass = `shrink-0 font-mono text-xs whitespace-nowrap ${
    planned.is_overdue === true ? 'text-warning-text' : 'text-text-muted'
  }`
  const suffix = TYPE_SUFFIX[planned.type]
  const markPaidLabel = t(`rowActions.markPaid${suffix}`)

  // Menu order is fixed: the primary pay actions first, Delete always last.
  // Mark as paid is not in it - it is the row's visible button on fine
  // pointers (and the check button on coarse ones).
  const menuActions: ActionSheetAction[] = [
    ...(pending
      ? [{ label: t(`rowActions.paidDifferently${suffix}`), icon: SlidersHorizontal, onSelect: () => onOpenPay(planned) }]
      : []),
    { label: t('rowActions.edit'), icon: Pencil, onSelect: () => onOpen(planned) },
    { label: t('rowActions.copy'), icon: Copy, onSelect: () => onCopy(planned) },
    ...(pending && planned.recurring_id == null
      ? [{ label: t('recurring.makeRecurring'), icon: Repeat, onSelect: () => onMakeRecurring(planned) }]
      : []),
    ...(pending ? [{ label: t('rowActions.skip'), icon: Ban, onSelect: () => onSkip(planned) }] : []),
    { label: t('rowActions.delete'), icon: Trash2, destructive: true, onSelect: () => onDelete(planned) },
  ]

  return (
    <SwipeRow
      enabled={isTouch && canWrite && pending}
      actions={[
        { key: 'paidDifferently', label: t(`rowActions.paidDifferentlyShort${suffix}`), icon: SlidersHorizontal, onSelect: () => onOpenPay(planned) },
        { key: 'delete', label: t('rowActions.delete'), icon: Trash2, destructive: true, onSelect: () => onDelete(planned) },
      ]}
    >
      <div
        {...tappableProps(() => onOpen(planned))}
        // data-planned-row-id is the row's address for the planned page's
        // panel-close focus return.
        data-planned-row-id={planned.id}
        aria-current={selected ? 'true' : undefined}
        className={`flex items-center gap-3 px-4 py-3 text-sm border-l-2 density-compact:py-1 @min-[560px]:density-compact:h-8 active:bg-surface-hover transition-colors cursor-pointer ${
          selected ? 'border-l-primary bg-surface-hover' : 'border-l-transparent'
        }`}
      >
        {isTouch && canWrite && pending && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onMarkPaid(planned)
            }}
            onKeyDown={stopActivationKeys}
            disabled={paymentPending}
            aria-label={markPaidLabel}
            className={CHECK_BUTTON_CLASS}
          >
            <Check size={16} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
        <span className={`hidden @min-[560px]:inline ${dateClass}`}>{formatWeekdayDate(displayDate)}</span>
        <div className="min-w-0 flex-1">
          {/* Narrow list (phones, or beside an open panel): the name takes
              the first line alone, the date moves to the second, and the
              status chip sits under the amount. From 560px of list width
              everything shares one line and the date leads the row. */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 @min-[560px]:flex-nowrap">
            <span className="basis-full text-text truncate @min-[560px]:basis-auto">{planned.name}</span>
            <span className={`@min-[560px]:hidden ${dateClass}`}>{formatWeekdayDate(displayDate)}</span>
            <span className="hidden @min-[560px]:inline-flex">
              <PlannedStatusChip planned={planned} />
            </span>
            {planned.recurring_id != null && (
              <span className="text-text-muted" title={t('recurring.badge')}>
                <Repeat size={12} className="inline" aria-hidden="true" />
              </span>
            )}
          </div>
          <div className="text-[10px] font-mono text-text-muted truncate density-compact:hidden">
            {[displayCategory?.name, displayAccountName ?? t('noAccount')].filter(Boolean).join(' · ')}
          </div>
        </div>
        <div className="flex items-center gap-3 shrink-0 pl-3">
          <div className="text-right">
            <span className={`font-mono whitespace-nowrap ${signedAmountClass(planned.type)}`}>
              {planned.type === 'expense' ? '−' : planned.type === 'income' ? '+' : ''}
              {formatAmount(displayAmount)}
              {multiCurrency ? ' ' + displayCurrency : ''}
            </span>
            <div className="mt-0.5 @min-[560px]:hidden">
              <PlannedStatusChip planned={planned} />
            </div>
            {paidDiffers && (
              <div className="text-[10px] font-mono text-text-muted whitespace-nowrap density-compact:hidden">
                {t('record.plannedValue', { value: formatAmount(planned.amount, planned.currency_code) })}
              </div>
            )}
          </div>
          {/* The actions wrapper stops a button's click, and Enter and Space
              pressed on it, before they reach the row's handlers: the action
              must run alone, never double-fire. Every other key still
              reaches the page, so Escape can close an open panel. */}
          {!isTouch && canWrite && (
            <div
              className="flex items-center gap-2"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={stopActivationKeys}
            >
              {pending && (
                <button type="button" onClick={() => onMarkPaid(planned)} disabled={paymentPending} className={secondaryButtonClass}>
                  <Check size={13} className="inline mr-1" aria-hidden="true" />
                  {markPaidLabel}
                </button>
              )}
              <OverflowMenu label={t('rowActions.moreAria', { name: planned.name })} actions={menuActions} />
            </div>
          )}
        </div>
      </div>
    </SwipeRow>
  )
}
