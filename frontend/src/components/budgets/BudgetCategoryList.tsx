import { useState, type KeyboardEvent } from 'react'
import { Link } from 'react-router-dom'
import { CalendarClock, ChevronRight, MoreHorizontal, Plus } from 'lucide-react'
import { Trans, useTranslation } from 'react-i18next'
import type { Category } from '../../types'
import type { ActionSheetAction } from '../common/ActionSheet'
import { formatAmount, formatQuickPickDate, subtractAmounts } from '../../utils/format'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { controlHeightClass, inputClass, planInputClass, primaryButtonClass, secondaryButtonClass } from '../common/formStyles'
import OverflowMenu, { OVERFLOW_TRIGGER_CLASS } from '../common/OverflowMenu'
import ArchivedBadge from '../common/ArchivedBadge'
import Disclosure from '../common/Disclosure'
import { recordGlyph } from '../common/IconColorPicker'
import BudgetBar from './BudgetBar'

/** One phone card's data, derived page-side (derivations and surface gates
 *  stay in the page): the ledger row plus display-only status, spend ratio
 *  and Activity deep link. */
export interface BudgetCategoryCardRow {
  category: Category
  planned: string
  actual: string
  remaining: string
  /** Scheduled money for this category and the viewed currency (wire
   *  fields): the total, its still-unpaid part, how many planned items
   *  make it up (total and still-unpaid counts), the earliest pending
   *  item and the latest paid date. */
  scheduled: string
  scheduled_pending: string
  scheduled_count: number
  /** How many of the scheduled items are still unpaid - the basis for
   *  the scheduled line's "N items" plural, so paid items drop out. */
  scheduled_pending_count: number
  next_scheduled: { name: string; planned_date: string } | null
  last_paid_date: string | null
  status: 'over' | 'near' | 'onTrack'
  /** Display-only spend ratio in percent: attention ordering only. The bar
   *  derives its own fill width from the exact strings. */
  pct: number
  /** /transactions deep link for this category and the viewed period. */
  activityUrl: string
  /** /planned deep link for this category and the viewed period: the
   *  scheduled line's target. */
  scheduledUrl: string
  /** Exact cents by which the still-unpaid scheduled money exceeds the
   *  remaining plan (page-side subtractAmounts), or null when it fits.
   *  Selects the scheduled line's warning variant. */
  scheduledOverBy: string | null
}

export interface BudgetCategoryGroup {
  key: 'attention' | 'onTrack' | 'archived'
  rows: BudgetCategoryCardRow[]
}

/** Group heading keys as a literal map so the typed t() resolves each
 *  one statically (a wide string key would not compile). */
const GROUP_HEADING_KEYS = {
  attention: 'detail.groupNeedsAttention',
  onTrack: 'detail.groupOnTrack',
  archived: 'detail.groupArchived',
} as const

/** The list's last row (writers only, absent during batch plan editing):
 *  a category name plus an optional plan for the viewed period. All state
 *  lives in the page - the card renders what it is given and forwards
 *  submits, like the edit-plan drafts. */
export interface BudgetCategoryAddRow {
  name: string
  plan: string
  /** The plan field renders only while the viewed period is editable
   *  (past periods are immutable history), decided page-side. */
  showPlan: boolean
  pending: boolean
  onNameChange: (value: string) => void
  onPlanChange: (value: string) => void
  onSubmit: () => void
}

interface BudgetCategoryListProps {
  groups: BudgetCategoryGroup[]
  activeCurrency: string
  /* Edit-plan props - all state lives in the page: the drafts map for the
     viewed currency (keyed `${categoryId}:${currencyCode}`), the shared
     draft change handler, per-row server errors from a failed Save, and
     the per-row scheduled totals a row may adopt (see scheduledOffers). A
     key present in the drafts map = that row renders an input. */
  editDrafts: Record<string, string | undefined>
  onDraftChange: (key: string, value: string) => void
  /** Row key -> scheduled total the row may adopt with one tap, derived
   *  page-side: present only while the row holds a draft, its scheduled
   *  total is above zero and the draft differs from it (canonical
   *  compare). The value is the exact wire string the button fills the
   *  draft with. */
  scheduledOffers: Record<string, string>
  rowErrors: Record<string, string>
  /** Enter/Escape on a draft input: save runs through the page's savePlan
   *  guards (invalid-draft toast, changed rows only, in-flight save);
   *  cancel mirrors the footer Cancel (a dirty draft asks first). The page
   *  owns both behaviors - the card only forwards the keys. */
  onSavePlan: () => void
  onCancelEdit: () => void
  /** Elapsed share of the viewed period (elapsedShare in utils/budgetPace),
   *  or null when the period does not contain today: the cards' bars then
   *  carry no tick and no pace word. */
  paceElapsed: number | null
  /** Per-row menu actions: the page owns the flows (rename, merge, archive,
   *  delete); the cards render one visible trigger per row - the anchored
   *  OverflowMenu on fine pointers, the page's ActionSheet on touch. */
  menuActions: (category: Category) => ActionSheetAction[]
  onOpenMenu: (category: Category) => void
  /** Archived categories for the collapsed group at the bottom of the
   *  list, fed from the page's archived-inclusive query. */
  archived: Category[]
  /** The add-category row's page-owned state (undefined hides the row). */
  addRow?: BudgetCategoryAddRow
}

/** Bar fill per the card spec's status table (NOT the page currency strip's
 *  severityFill, whose 95% split belongs to the strip): primary under 75%,
 *  warning at 75%+ without going over, negative over. Color lives on the bar. */
const fillClassOf = (status: BudgetCategoryCardRow['status']): string =>
  status === 'over' ? 'bg-negative' : status === 'near' ? 'bg-warning' : 'bg-primary'

/** Status-word and amount-left text color: negative on over rows, the
 *  warning text token on near-limit rows, muted otherwise. */
const statusTextClass = (status: BudgetCategoryCardRow['status']): string =>
  status === 'over' ? 'text-negative-text' : status === 'near' ? 'text-warning-text' : 'text-text-muted'

/** Trailing-chevron Activity link: >=44x44 on coarse pointers via padding +
 *  pointer-coarse floors, modeled on the page's custom-cadence header
 *  buttons. */
const chevronLinkClass =
  'flex items-center justify-center p-1.5 rounded-none text-text-muted hover:text-text hover:bg-surface-hover transition-colors ' +
  'pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

/** Exact above-zero test on a money string - same shape as the page's
 *  isAboveZero (subtractAmounts never emits '-0.00', so a leading minus
 *  or exact zero is "nothing"). Gates the scheduled line and picks its
 *  pending vs paid sentence. */
const isAboveZero = (amount: string): boolean => {
  const diff = subtractAmounts(amount, '0')
  return !diff.startsWith('-') && diff !== '0.00'
}

/** Scheduled-line link under the bar: a muted caption in the normal
 *  variant, the warning box (warning bg, border and text) when the
 *  still-unpaid scheduled money exceeds the remaining plan. The whole
 *  line is mono: it carries an amount and a date, and financial data
 *  renders in JetBrains Mono, never Geist. Focus ring matches the
 *  chevron link above. */
const scheduledLinkClass = (warning: boolean): string =>
  warning
    ? 'flex items-center gap-1.5 rounded-sm border border-warning/40 bg-warning-bg px-2 py-1 font-mono text-xs text-warning-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'
    : 'flex items-center gap-1.5 font-mono text-xs text-text-muted transition-colors hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

export default function BudgetCategoryList({
  groups,
  activeCurrency,
  editDrafts,
  onDraftChange,
  scheduledOffers,
  rowErrors,
  onSavePlan,
  onCancelEdit,
  paceElapsed,
  menuActions,
  onOpenMenu,
  archived,
  addRow,
}: BudgetCategoryListProps) {
  const { t } = useTranslation('budgets')
  const isTouch = useIsTouch()
  const [archivedOpen, setArchivedOpen] = useState(false)

  // One visible menu trigger per row: fine pointers open the anchored
  // OverflowMenu, touch opens the row's ActionSheet (hosted by the page).
  const menuTrigger = (category: Category) =>
    isTouch ? (
      <button
        type="button"
        onClick={() => onOpenMenu(category)}
        aria-label={t('detail.rowMenuAria', { name: category.name })}
        className={OVERFLOW_TRIGGER_CLASS}
      >
        <MoreHorizontal size={16} strokeWidth={1.5} aria-hidden="true" />
      </button>
    ) : (
      <OverflowMenu label={t('detail.rowMenuAria', { name: category.name })} actions={menuActions(category)} />
    )

  return (
    <div className="space-y-3">
      {groups.map((group) =>
        group.rows.length === 0 ? null : (
          <div key={group.key}>
            <div className="text-[10px] font-mono uppercase tracking-wider text-text-muted px-1 mb-1.5">
              {t(GROUP_HEADING_KEYS[group.key])}
            </div>
            <div className="space-y-2">
              {group.rows.map((row) => {
                const {
                  category,
                  planned,
                  actual,
                  remaining,
                  status,
                  activityUrl,
                  scheduled,
                  scheduled_pending,
                  scheduled_count,
                  scheduled_pending_count,
                  next_scheduled,
                  last_paid_date,
                  scheduledUrl,
                  scheduledOverBy,
                } = row
                const cellKey = `${category.id}:${activeCurrency}`
                const draft = editDrafts[cellKey]
                const statusWord = status === 'over' ? t('detail.statusOver') : status === 'near' ? t('detail.statusNearLimit') : null
                const statusColor = statusTextClass(status)
                // The scheduled line's sentence, warning first: the pending
                // money that no longer fits the remaining plan (exact cents,
                // decided page-side), then the pending money with its next
                // item (by name when exactly one, else the pluralized
                // still-unpaid count), then the paid total. Null renders no
                // line - nothing scheduled, or the paid figure without a
                // recorded paid date (paid money always carries one, so
                // this cannot arise from the summary).
                let scheduledLine: { text: string; warning: boolean } | null = null
                if (isAboveZero(scheduled)) {
                  if (scheduledOverBy != null) {
                    scheduledLine = {
                      warning: true,
                      text: t('detail.scheduledOverLine', {
                        pending: formatAmount(scheduled_pending),
                        difference: formatAmount(scheduledOverBy),
                      }),
                    }
                  } else if (isAboveZero(scheduled_pending)) {
                    scheduledLine = {
                      warning: false,
                      text:
                        scheduled_count === 1 && next_scheduled
                          ? t('detail.scheduledNextOne', {
                              pending: formatAmount(scheduled_pending),
                              name: next_scheduled.name,
                              date: formatQuickPickDate(next_scheduled.planned_date, 'date'),
                            })
                          // The plural counts items still to pay, not the
                          // scheduled total: after one of two items is paid
                          // the line reads "1 item", not "2 items".
                          : t('detail.scheduledCount', {
                              count: scheduled_pending_count,
                              pending: formatAmount(scheduled_pending),
                            }),
                    }
                  } else if (last_paid_date != null) {
                    scheduledLine = {
                      warning: false,
                      text: t('detail.scheduledPaid', {
                        scheduled: formatAmount(scheduled),
                        date: formatQuickPickDate(last_paid_date, 'date'),
                      }),
                    }
                  }
                }
                return (
                  <div key={category.id} className="bg-surface border border-border rounded-sm p-3">
                    {/* Row 1 per the card spec: name left, spent-of-planned
                        right, trailing chevron to the Activity list and the
                        row's menu trigger. The name yields: with basis 0
                        truncation it is the member that shrinks when the
                        fixed-width figures and controls fill the row. When
                        the figures would leave the name less than its 8rem
                        basis they wrap to their own right-aligned line
                        instead. */}
                    <div className="flex flex-wrap items-center gap-x-2 mb-2">
                      <span className={`text-xs font-medium ${category.is_archived ? 'text-text-muted' : 'text-text'} min-w-0 flex-[1_1_8rem] truncate`}>{category.name}</span>
                      <span className="ml-auto flex items-center gap-1 shrink-0">
                        {category.is_archived && <ArchivedBadge />}
                        {draft !== undefined ? (
                          /* Batch planned input while this row holds a draft;
                             the spent figure stays visible above it for
                             context. text (not number) input: comma-decimal
                             typing reaches JS as text and the page
                             normalizes at the Save boundary. */
                          <span className="flex flex-col items-end">
                            <span className="font-mono text-xs font-medium tabular-nums text-text whitespace-nowrap">
                              {formatAmount(actual)}
                            </span>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={draft}
                              aria-label={t('detail.plannedFor', { name: category.name })}
                              onChange={(e) => onDraftChange(cellKey, e.target.value)}
                              onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
                                // Enter saves, Escape cancels - the same
                                // keys as the desktop ledger's draft input.
                                if (e.key === 'Enter') {
                                  e.preventDefault()
                                  onSavePlan()
                                } else if (e.key === 'Escape') {
                                  e.preventDefault()
                                  // Consume the key: a dirty draft opens the
                                  // discard ConfirmDialog within this same
                                  // keypress (BottomSheet's useOverlay on
                                  // mobile), and its fresh document-level
                                  // Escape listener would otherwise see this
                                  // still-dispatching keystroke and close the
                                  // dialog before it ever paints.
                                  e.stopPropagation()
                                  onCancelEdit()
                                }
                              }}
                              className={planInputClass}
                            />
                            {scheduledOffers[cellKey] && (
                              /* Offer the row's scheduled total: one tap
                                  fills the draft with the exact wire
                                  string; nothing saves until Save plan. */
                              <button
                                type="button"
                                onClick={() => onDraftChange(cellKey, scheduledOffers[cellKey])}
                                className={`${secondaryButtonClass} whitespace-nowrap mt-1 font-sans`}
                              >
                                {/* The amount rides a mono span: Geist never renders a currency amount. */}
                                <Trans
                                  i18nKey="detail.useScheduled"
                                  t={t}
                                  values={{ amount: formatAmount(scheduledOffers[cellKey]) }}
                                  components={{ amount: <span className="font-mono tabular-nums" /> }}
                                />
                              </button>
                            )}
                            {rowErrors[cellKey] && <span className="text-negative text-xs mt-0.5 text-right">{rowErrors[cellKey]}</span>}
                          </span>
                        ) : (
                          <span className={`font-mono text-xs font-medium tabular-nums ${category.is_archived ? 'text-text-muted' : 'text-text'} whitespace-nowrap`}>
                            {formatAmount(actual)}{' '}
                            <span className="text-[10px] text-text-muted">
                              {t('detail.ofAmount', { amount: formatAmount(planned) })}
                            </span>
                          </span>
                        )}
                        <Link
                          to={activityUrl}
                          aria-label={t('detail.viewCategoryActivity', { name: category.name })}
                          className={chevronLinkClass}
                        >
                          <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
                        </Link>
                        {menuTrigger(category)}
                      </span>
                    </div>
                    {category.is_archived ? (
                      /* Muted archived card: the remaining figure stands in
                          for the bar - no fill, no status word, no pace
                          tick; the badge above carries the state, and the
                          page sends no over-by warning for these rows. */
                      <p className="font-mono text-xs text-text-muted mb-1.5">
                        {t('detail.amountLeft', { amount: formatAmount(remaining) })}
                      </p>
                    ) : (
                      /* Bar and status row: the shared bar owns the tick and
                          the pace word; the status word and the figure are
                          the card's, both in the status color. */
                      <BudgetBar
                        spent={actual}
                        planned={planned}
                        fillClass={fillClassOf(status)}
                        elapsed={paceElapsed}
                        statusWord={statusWord}
                        statusWordClass={statusColor}
                        trailing={t('detail.amountLeft', { amount: formatAmount(remaining) })}
                        trailingClass={statusColor}
                        className="mb-1.5"
                      />
                    )}
                    {scheduledLine && (
                      /* Scheduled line under the bar (outside it): one
                          link to the planned list for this category and
                          the viewed period. */
                      <Link
                        to={scheduledUrl}
                        className={scheduledLinkClass(scheduledLine.warning)}
                      >
                        <CalendarClock size={14} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
                        <span>{scheduledLine.text}</span>
                      </Link>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        ),
      )}
      {addRow && (
        /* The list's last row: a name plus, while the viewed period is
            editable, an optional plan for it. Enter in either field adds
            and keeps the row - the page clears both fields on success, so
            focus stays for the next one. */
        <form
          onSubmit={(e) => { e.preventDefault(); addRow.onSubmit() }}
          className="border border-border rounded-sm bg-surface p-3 space-y-2"
        >
          <input
            type="text"
            value={addRow.name}
            onChange={(e) => addRow.onNameChange(e.target.value)}
            placeholder={t('detail.newCategoryPlaceholder')}
            maxLength={100}
            className={inputClass}
          />
          {addRow.showPlan && (
            <input
              type="text"
              inputMode="decimal"
              value={addRow.plan}
              onChange={(e) => addRow.onPlanChange(e.target.value)}
              placeholder={t('detail.addPlanPlaceholder')}
              className={`${inputClass} text-right`}
            />
          )}
          <button type="submit" disabled={addRow.pending || addRow.name.trim() === ''} className={`${primaryButtonClass} w-full`}>
            <Plus size={13} className="inline mr-1" aria-hidden="true" />
            {addRow.pending ? t('detail.addingCategory') : t('detail.addCategory')}
          </button>
        </form>
      )}
      {archived.length > 0 && (
        /* Archived categories: a collapsed group at the bottom of the list,
            fed from the page's archived-inclusive query. Restore and Delete
            live in each row's menu. */
        <div className="pt-1">
          <Disclosure
            title={t('detail.archivedCount', { count: archived.length })}
            open={archivedOpen}
            onToggle={() => setArchivedOpen((prev) => !prev)}
          >
            <div className="border border-border rounded-sm divide-y divide-border">
              {archived.map((category) => (
                <div key={category.id} className={`flex items-center justify-between gap-2 px-3 ${controlHeightClass}`}>
                  <span className="flex items-center gap-2 min-w-0">
                    {recordGlyph(category)}
                    <span className="text-sm truncate text-text-muted">{category.name}</span>
                  </span>
                  <span className="flex items-center gap-2 shrink-0">
                    <ArchivedBadge />
                    {menuTrigger(category)}
                  </span>
                </div>
              ))}
            </div>
          </Disclosure>
        </div>
      )}
    </div>
  )
}
