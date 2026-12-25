import { Link } from 'react-router-dom'
import { Pencil, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { usePermissions } from '../../hooks/usePermissions'
import { displayPeriodName, exceedsShare, formatAmount, formatPeriodRange, subtractAmounts, sumAmounts } from '../../utils/format'
import { todayIsoDate } from '../../utils/dates'
import type { Period } from '../../types'

/** Temporal classification of a period against today - byte-equivalent copy
 *  of PeriodPicker's module-private temporalOf (same string-compare idiom as
 *  BudgetDetailPage's isPast/isFuture: ISO yyyy-MM-dd strings compare
 *  chronologically as plain strings). Not exported there, so copied here;
 *  keep the bodies identical if either changes. */
type Temporal = 'past' | 'current' | 'future'

function temporalOf(period: Period, todayIso: string): Temporal {
  if (period.end_date < todayIso) return 'past'
  if (period.start_date > todayIso) return 'future'
  return 'current'
}

/** CURRENT tag - class string verbatim from PeriodPicker's CurrentChip
 *  (module-private there; copied, not extracted - two consumers do not
 *  justify churning the picker in this task). The bg-surface fill keeps it
 *  legible over the card's hover bg. No icon. Label is a prop: the chip text
 *  is translated by the component that renders it. */
function CurrentChip({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center px-2 py-0.5 border border-border rounded-sm font-mono text-[10px] font-medium uppercase tracking-wider bg-surface text-text select-none shrink-0">
      {label}
    </span>
  )
}

/** Attention status of one period card, from the status currency's figures:
 *  over = spent more than planned while a plan exists (exceedsShare - exact
 *  BigInt cents; the chip is a status claim, never a display rounding), near
 *  limit = 75% of plan and up but not over (4×actual vs 3×planned
 *  cross-multiplied in exact cents - a float 0.75 compare can flip a card at
 *  exact equality), else on track. Both attention arms need a plan: with no
 *  plan there is nothing to read against. */
type CardStatus = 'over' | 'near' | 'onTrack'

function statusOf(planned: string, actual: string): CardStatus {
  // Exact above-zero test (subtractAmounts never emits '-0.00').
  const planDiff = subtractAmounts(planned, '0')
  if (planDiff.startsWith('-') || planDiff === '0.00') return 'onTrack'
  if (exceedsShare(actual, planned, 10000)) return 'over'
  const quarterPast = subtractAmounts(
    sumAmounts([actual, actual, actual, actual]),
    sumAmounts([planned, planned, planned]),
  )
  return quarterPast.startsWith('-') ? 'onTrack' : 'near'
}

/** Status chip classes: the CURRENT chip's rectangular shape (never a pill);
 *  the word carries the status, color only accents it. Over wears the
 *  budget page's chip combo, Near limit the warning text token, the
 *  informational statuses stay muted; the bg-surface fill keeps every chip
 *  legible over the card's hover bg. */
const statusChipBase =
  'inline-flex items-center px-2 py-0.5 border rounded-sm font-mono text-[10px] font-medium uppercase tracking-wider select-none shrink-0'
const statusChipClass: Record<CardStatus | 'notStarted', string> = {
  over: `${statusChipBase} border-negative/20 bg-negative-bg text-negative-text`,
  near: `${statusChipBase} border-border bg-surface text-warning-text`,
  onTrack: `${statusChipBase} border-border bg-surface text-text-muted`,
  notStarted: `${statusChipBase} border-border bg-surface text-text-muted`,
}

/** Chip label keys, resolved through the card's own namespaced t() - the
 *  words match the budget page's status chips (Over / Near limit); keys at
 *  module scope, never English text. */
const STATUS_LABEL_KEYS = {
  notStarted: 'periodCard.statusNotStarted',
  over: 'periodCard.statusOver',
  near: 'periodCard.statusNearLimit',
  onTrack: 'periodCard.statusOnTrack',
} as const

type StatusTone = keyof typeof STATUS_LABEL_KEYS

/** Per-currency planned/actual figures for one period, verbatim from the
 *  budget-history report (the same source the budget page's totals read,
 *  so the two surfaces agree by construction). */
type PeriodTotals = Record<string, { planned: string; actual: string }>

interface PeriodCardProps {
  period: Period
  budgetId: number
  /** This period's figures from the budget-history report; absent while the
   *  report loads or when it carries nothing for this period (the figures
   *  block and the figures-derived chip stay hidden). */
  totals?: PeriodTotals
  /** The budget's first currency: the status chip reads it when the period
   *  has figures for it, else the first currency figures exist for. */
  preferredCurrency?: string
  /** Figure lines carry their currency code (multi-currency budgets). */
  multiCurrency: boolean
  /** Open the edit modal for this period (custom periods only - the card
   *  already gates the icons on is_custom, so these fire only for custom). */
  onEdit: (period: Period) => void
  /** Open the delete confirm dialog for this period. */
  onDelete: (period: Period) => void
}

/**
 * One budget period as a card on the periods page. The whole card is a Link
 * to the budget detail page seeded with ?period=<id> (PR #84 deep link - the
 * detail page reads it on mount), so keyboard activation and the focus ring
 * come free. Card classes mirror BudgetsPage's budget card (bg-only hover;
 * borders are structural, so no border-color shift on hover). Temporal
 * muting is TEXT ONLY (picker vocabulary): past name text-text-muted, past
 * range text-text-muted/60, no background tint; hover still applies.
 *
 * Below the range the card shows the period's figures (spent of planned and
 * what is left, one line per currency, left = planned - actual in exact
 * cents) plus a single status chip: future periods are not started
 * regardless of figures, the other statuses read the preferred currency's
 * figures. "Plan copied from ..." appears while the period's plan is still
 * a pristine copy (copy link set, plan never edited).
 *
 * Edit/delete icons appear ONLY on is_custom periods for admins: the backend
 * raises PeriodNotEditableError on update AND delete of auto-created periods
 * (budgeting/services.py), so auto-created periods render no dead buttons.
 * Adjacent icon buttons (BudgetsPage pattern): real padded hit areas instead
 * of .touch-hit (expanded areas would overlap); on coarse pointers they grow
 * to the 44px floor, -my-3 keeps the card header height unchanged.
 *
 * Zero state, zero effects - lint-quiet by construction.
 */
export default function PeriodCard({ period, budgetId, totals, preferredCurrency, multiCurrency, onEdit, onDelete }: PeriodCardProps) {
  const { t } = useTranslation('budgets')
  const { canManageAccounts } = usePermissions()
  // Page idiom (PeriodPicker, BudgetDetailPage): today's local ISO date,
  // computed per render and compared against the period's ISO dates.
  const todayIso = todayIsoDate()
  const temporal = temporalOf(period, todayIso)
  // Custom periods are admin-manageable; auto-created ones are immutable history.
  const canManagePeriod = period.is_custom && canManageAccounts
  // The name shown and spoken for this card: an app-generated monthly name
  // follows the UI language, a typed name stays as typed. One derivation
  // serves the title and both icon labels so they never disagree.
  const displayName = displayPeriodName(period)
  // The chip's figures: the budget's first currency when the period has
  // figures for it, else the first currency the period has figures for.
  const statusRow = totals
    ? (preferredCurrency != null ? totals[preferredCurrency] : undefined) ?? Object.values(totals)[0]
    : undefined
  const statusTone: StatusTone | null =
    temporal === 'future'
      ? 'notStarted'
      : statusRow
        ? statusOf(statusRow.planned, statusRow.actual)
        : null

  return (
    <Link
      to={`/budgets/${budgetId}?period=${period.id}`}
      className="border border-border rounded-sm bg-surface p-4 hover:bg-surface-hover active:bg-surface-hover transition-colors"
    >
      <div className="flex items-center gap-2">
        <span
          className={
            'text-sm font-medium truncate ' + (temporal === 'past' ? 'text-text-muted' : 'text-text')
          }
        >
          {displayName}
        </span>
        {temporal === 'current' && <CurrentChip label={t('periodCard.current')} />}
        {statusTone && (
          <span className={statusChipClass[statusTone]}>{t(STATUS_LABEL_KEYS[statusTone])}</span>
        )}
        {canManagePeriod && (
          <span className="ml-auto flex items-center gap-1">
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                onEdit(period)
              }}
              title={t('periodCard.editTitle', { name: displayName })}
              aria-label={t('periodCard.editTitle', { name: displayName })}
              className="flex items-center justify-center p-1.5 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] pointer-coarse:-my-3 text-text-muted hover:text-text"
            >
              <Pencil size={13} />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                onDelete(period)
              }}
              title={t('periodCard.deleteTitle', { name: displayName })}
              aria-label={t('periodCard.deleteTitle', { name: displayName })}
              className="flex items-center justify-center p-1.5 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] pointer-coarse:-my-3 text-text-muted hover:text-negative"
            >
              <Trash2 size={13} />
            </button>
          </span>
        )}
      </div>
      <div
        className={
          'mt-2 font-mono text-[11px] ' + (temporal === 'past' ? 'text-text-muted/60' : 'text-text-muted')
        }
      >
        {formatPeriodRange(period.start_date, period.end_date)}
      </div>
      {totals && Object.keys(totals).length > 0 && (
        <div className="mt-2 space-y-1">
          {Object.entries(totals).map(([code, row]) => (
            <p key={code} className="font-mono text-xs text-text tabular-nums">
              {t('card.spentOf', { spent: formatAmount(row.actual), planned: formatAmount(row.planned) })}
              {multiCurrency ? ` ${code}` : ''}
              {', '}
              {t('detail.amountLeft', { amount: formatAmount(subtractAmounts(row.planned, row.actual)) })}
            </p>
          ))}
        </div>
      )}
      {period.plan_copied_from_name != null && period.plan_edited_at == null && (
        <div className="mt-2 font-mono text-[11px] text-text-muted">
          {t('detail.planCopiedFrom', { name: period.plan_copied_from_name })}
        </div>
      )}
    </Link>
  )
}
