import { useId, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { AlertCircle, Bookmark as BookmarkIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import Modal from '../../common/Modal'
import { radioGroupKeyDown } from '../../common/IconColorPicker'
import { useCreateBookmark, useUpdateBookmark } from '../../../hooks/useBookmarks'
import { useBookmarkSummaryLookups } from '../../../hooks/useBookmarkSummaries'
import { useUserPreferences } from '../../../contexts/UserPreferencesContext'
import {
  BOOKMARK_COLOR_KEYS,
  BOOKMARK_ICONS,
  BOOKMARK_ICON_KEYS,
  BookmarkGlyph,
  bookmarkColorVar,
} from '../../bookmarks/bookmarkMeta'
import {
  describeView,
  formatSavedDates,
  rangePresetPhrase,
  savedRangePreset,
  suggestName,
  type SavedRangePreset,
} from '../../../utils/bookmarkSummary'
import type { Bookmark } from '../../../types'
import { getApiErrorMessage } from '../../../utils/errors'
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../../common/formStyles'

interface BookmarkFormModalProps {
  // Create: exactly one of budgetContext / pageContext / accountContext
  // set. Edit: bookmark set, contexts null. Update: bookmark AND
  // pageContext set - the current view's params replace the stored ones on
  // save (update-in-place after the view's filters drifted from a bookmark
  // it was opened with).
  budgetContext?: { budgetId: number; budgetName: string; currencyCode: string } | null
  pageContext?: { kind: 'transactions' | 'planned' | 'transfers'; params: Record<string, string> } | null
  accountContext?: { accountId: number; accountName: string } | null
  // Edit/update source; null in create mode. The kind and the budget or
  // account stay fixed; edit re-sends the stored facets (params/currency)
  // unchanged, update re-sends them from the view.
  bookmark?: Bookmark | null
  onClose: () => void
}

/** Currency chip class, shared by the preview row and the budget summary
 *  line (mono code only - never an amount). */
const chipClass =
  'inline-flex items-center px-2 py-0.5 border border-border rounded-sm font-mono text-[10px] font-medium uppercase tracking-wider bg-surface text-text select-none'

/** A params dict with its concrete dates swapped for the moving `range`
    preset (dates that move with the calendar are stored as the preset). */
function withRange(params: Record<string, string>, preset: SavedRangePreset): Record<string, string> {
  const swapped = { ...params }
  delete swapped['from']
  delete swapped['to']
  swapped['range'] = preset
  return swapped
}

/**
 * Shared create/edit/update form for personal bookmarks. Mount-per-use
 * modal shape: fields seed from the props in the useState initializers, so
 * the caller must render this component ONLY while the form is open
 * (unmount on close; list-page callers add a per-session key) - that
 * remount is what re-seeds state for the next session, with zero
 * open-effects.
 */
export default function BookmarkFormModal({
  budgetContext,
  // Default null: edit-mode callers (Bookmarks/Account/BudgetDetail pages)
  // omit this prop, and omission must read the same as an explicit null -
  // otherwise `pageContext !== null` below flips a plain edit into update.
  pageContext = null,
  accountContext,
  bookmark,
  onClose,
}: BookmarkFormModalProps) {
  const { t } = useTranslation('bookmarks')
  const { calendarStartDay } = useUserPreferences()
  const summaryLookups = useBookmarkSummaryLookups()
  const isEdit = !!bookmark
  // Update mode: an edit whose params seed from the live view instead of
  // the stored dict - the menu's update-in-place row.
  const isUpdate = isEdit && pageContext !== null

  // Prefill via lazy initializers, not open-effects (see docblock). Create
  // prefill: the budget's name, else the suggested name built from the same
  // words as the summary ("Expense: Coffee") - the suggestion seeds once and
  // stays until the user types. Edit prefill: the bookmark's own name.
  // Unknown stored icon/color keys (e.g. an import from a different palette)
  // clamp to the registry defaults - the pickers only offer registry keys,
  // and BookmarkGlyph owns the render fallback.
  const [name, setName] = useState(() => {
    if (isEdit) return bookmark!.name
    if (budgetContext) return budgetContext.budgetName
    if (accountContext) return accountContext.accountName
    // Props contract: create mode sets exactly one context.
    return suggestName(pageContext!.kind, pageContext!.params, summaryLookups, t)
  })
  const [icon, setIcon] = useState(() => {
    const initial = bookmark?.icon ?? 'bookmark'
    return BOOKMARK_ICON_KEYS.includes(initial) ? initial : 'bookmark'
  })
  const [color, setColor] = useState(() => {
    const initial = bookmark?.color ?? BOOKMARK_COLOR_KEYS[0]
    return BOOKMARK_COLOR_KEYS.includes(initial) ? initial : BOOKMARK_COLOR_KEYS[0]
  })
  // Field-level required error (shown under the input); cleared on typing.
  const [nameError, setNameError] = useState(false)
  // Dates that move: dates exactly equal to this week/month/year
  // save as the moving `range` preset; this escape stores the concrete
  // dates instead. Create and update mode - a plain edit re-sends the
  // stored params untouched.
  const [keepDates, setKeepDates] = useState(false)

  const createMutation = useCreateBookmark()
  const updateMutation = useUpdateBookmark()
  const pending = createMutation.isPending || updateMutation.isPending

  const iconCellRefs = useRef<(HTMLButtonElement | null)[]>([])
  const colorCellRefs = useRef<(HTMLButtonElement | null)[]>([])
  // The form's id: the pinned footer's submit button associates with the form
  // through it, because the footer slot renders outside the form element that
  // wraps the fields. Enter in the name field still submits.
  const formId = useId()

  // Read-only target facts. Create: from the context props; edit and
  // update: from the bookmark row.
  const targetCurrency = isEdit ? bookmark!.currency_code : budgetContext?.currencyCode ?? null
  const targetBudgetName = isEdit ? bookmark!.budget_name : budgetContext?.budgetName ?? null
  const targetAccountName = isEdit ? bookmark!.account_name : accountContext?.accountName ?? null

  // The params exactly as they will be SAVED: a preset-equal date range
  // swaps from/to for the moving preset unless the user chose to keep the
  // dates; otherwise they pass through verbatim. The params source is the
  // live view in create and update mode, the stored dict in edit mode.
  const savedPreset = pageContext ? savedRangePreset(pageContext.params, calendarStartDay) : null
  const storedParams = isEdit && !isUpdate ? bookmark!.params : (pageContext?.params ?? null)
  const effectiveParams =
    savedPreset !== null && !keepDates && storedParams !== null
      ? withRange(storedParams, savedPreset)
      : storedParams

  // The view in words (the plain-words summary): what this bookmark opens,
  // described from the saved params, ids resolved to names.
  const summary = describeView(
    isEdit ? bookmark!.kind : budgetContext ? 'budget' : accountContext ? 'account' : pageContext!.kind,
    effectiveParams ?? {},
    {
      ...summaryLookups,
      budgetName: targetBudgetName,
      accountName: targetAccountName,
      currencyCode: targetCurrency,
    },
    t,
  )
  // The concrete dates of the view being saved (create and update mode),
  // for the dates line and the keep-instead offer.
  const viewFrom = pageContext?.params['from'] ?? ''
  const viewTo = pageContext?.params['to'] ?? ''
  const viewDatesLabel = formatSavedDates(viewFrom, viewTo)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) {
      setNameError(true)
      return
    }
    // Toasts + close live here (the data hooks own only cache invalidation):
    // per-call callbacks, so the success/error copy sits with the component
    // that owns the namespace. The backend's case-insensitive duplicate-name
    // 400 arrives as a translated detail via getApiErrorMessage.
    if (isEdit) {
      // Full-replace PUT: the editable facets ride along unchanged, except
      // update mode writes the view's params over the stored ones. Budget
      // and account rows keep their currency/currency-less shape - a
      // budget-kind update must re-send currency_code (full replace).
      updateMutation.mutate(
        {
          id: bookmark!.id,
          data: {
            name: name.trim(),
            icon,
            color,
            currency_code: bookmark!.currency_code,
            params: isUpdate ? (effectiveParams ?? pageContext!.params) : bookmark!.params,
          },
        },
        {
          onSuccess: () => {
            toast.success(t('updated'))
            onClose()
          },
          onError: (error) => toast.error(getApiErrorMessage(error, t('updateFailed'))),
        },
      )
    } else if (budgetContext) {
      createMutation.mutate(
        {
          kind: 'budget',
          name: name.trim(),
          icon,
          color,
          budget_id: budgetContext.budgetId,
          currency_code: budgetContext.currencyCode,
        },
        {
          onSuccess: () => {
            toast.success(t('created'))
            onClose()
          },
          onError: (error) => toast.error(getApiErrorMessage(error, t('createFailed'))),
        },
      )
    } else if (accountContext) {
      createMutation.mutate(
        {
          kind: 'account',
          name: name.trim(),
          icon,
          color,
          account_id: accountContext.accountId,
        },
        {
          onSuccess: () => {
            toast.success(t('created'))
            onClose()
          },
          onError: (error) => toast.error(getApiErrorMessage(error, t('createFailed'))),
        },
      )
    } else if (pageContext) {
      createMutation.mutate(
        { kind: pageContext.kind, name: name.trim(), icon, color, params: effectiveParams ?? pageContext.params },
        {
          onSuccess: () => {
            toast.success(t('created'))
            onClose()
          },
          onError: (error) => toast.error(getApiErrorMessage(error, t('createFailed'))),
        },
      )
    }
  }

  return (
    // size="md" - sm is reserved for confirms/prompts; `open` hardcoded:
    // mount-per-use, the caller's conditional render IS the open state.
    <Modal
      open
      onClose={onClose}
      size="md"
      className="p-6"
      title={isUpdate ? t('updateTitle') : isEdit ? t('editTitle') : t('addTitle')}
      footer={
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} disabled={pending} className={secondaryButtonClass}>
            {t('cancel')}
          </button>
          <button type="submit" form={formId} disabled={pending} className={primaryButtonClass}>
            {pending ? t('saving') : t('save')}
          </button>
        </div>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="space-y-4">
        {/* Name. maxLength mirrors the backend's 100-char cap. */}
        <div>
          <label htmlFor="bookmark-name" className={labelClass}>{t('nameLabel')}</label>
          <input
            id="bookmark-name"
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              if (nameError) setNameError(false)
            }}
            maxLength={100}
            className={nameError ? `${inputClass} bg-negative-bg border-negative ring-1 ring-negative` : inputClass}
          />
          {nameError && (
            <div className="mt-1 flex items-center gap-1 text-[11px] text-negative font-medium">
              <AlertCircle size={12} className="shrink-0" />
              <span>{t('nameRequired')}</span>
            </div>
          )}
        </div>

        {/* Icon picker: 16 registry keys, grid-cols-8 (2 rows) collapsing to
            4 columns on mobile so 44px coarse-pointer cells fit. */}
        <div>
          <label className={labelClass}>{t('iconLabel')}</label>
          <div
            role="radiogroup"
            aria-label={t('iconLabel')}
            onKeyDown={(e) => radioGroupKeyDown(e, BOOKMARK_ICON_KEYS, icon, setIcon, iconCellRefs)}
            className="grid grid-cols-8 gap-1 max-sm:grid-cols-4"
          >
            {BOOKMARK_ICON_KEYS.map((key, i) => {
              // Inline member-expression lookup (a call-assigned capitalized
              // identifier reads as a component created during render to the
              // react-hooks lint; indexing the map is the sanctioned shape).
              const CellIcon = (key !== null && BOOKMARK_ICONS[key]) || BookmarkIcon
              const isSelected = key === icon
              return (
                <button
                  key={key}
                  ref={(el) => { iconCellRefs.current[i] = el }}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  tabIndex={isSelected ? 0 : -1}
                  aria-label={t(`icons.${key}`, { defaultValue: key })}
                  onClick={() => setIcon(key)}
                  className={`h-8 rounded-none flex items-center justify-center border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] ${
                    isSelected
                      ? 'border-primary ring-1 ring-primary text-text bg-surface-hover'
                      : 'border-border text-text-muted hover:text-text hover:bg-surface-hover'
                  }`}
                >
                  <CellIcon size={14} />
                </button>
              )
            })}
          </div>
        </div>

        {/* Color picker: 10 swatch keys rendered as squares via the palette
            CSS variables (user-chosen color data, not theme tokens). */}
        <div>
          <label className={labelClass}>{t('colorLabel')}</label>
          <div
            role="radiogroup"
            aria-label={t('colorLabel')}
            onKeyDown={(e) => radioGroupKeyDown(e, BOOKMARK_COLOR_KEYS, color, setColor, colorCellRefs)}
            className="flex flex-wrap gap-2"
          >
            {BOOKMARK_COLOR_KEYS.map((key, i) => {
              const isSelected = key === color
              return (
                <button
                  key={key}
                  ref={(el) => { colorCellRefs.current[i] = el }}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  tabIndex={isSelected ? 0 : -1}
                  aria-label={t(`colors.${key}`, { defaultValue: key })}
                  onClick={() => setColor(key)}
                  className={`h-8 w-8 rounded-none flex items-center justify-center border bg-surface hover:bg-surface-hover transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus pointer-coarse:h-[44px] pointer-coarse:w-[44px] ${
                    isSelected ? 'border-primary ring-1 ring-primary' : 'border-border'
                  }`}
                >
                  <span className="h-5 w-5 rounded-none" style={{ backgroundColor: bookmarkColorVar(key) }} />
                </button>
              )
            })}
          </div>
        </div>

        {/* Read-only view summary: what the bookmark opens, in words (ids
            resolved to names), plus the dates line where the params come
            from the live view (create and update): a preset-equal range
            says it moves with the calendar and offers the concrete dates
            instead; any other range says it is saved as dates. The target
            is fixed at create; edit/update show the same summary so the
            user knows which row they are editing. */}
        <div className="text-[11px] leading-relaxed text-text-muted">
          {/* Live preview: chosen glyph in the chosen swatch color, the typed
              name, and (budget targets) the currency chip. */}
          <div className="flex items-center gap-2 mb-1">
            <BookmarkGlyph bookmark={{ icon, color }} size={14} />
            <span className="text-xs text-text truncate">{name}</span>
            {targetCurrency && <span className={chipClass}>{targetCurrency}</span>}
          </div>
          <p>{summary}</p>
          {pageContext && (savedPreset !== null || viewDatesLabel !== null) && (
            <div>
              <p>
                {t('datesLabel')}:{' '}
                {savedPreset !== null && !keepDates
                  ? t('datesMoves', { preset: rangePresetPhrase(savedPreset, t) })
                  : t('datesFixed', { dates: viewDatesLabel ?? '' })}
              </p>
              {savedPreset !== null && !keepDates && (
                <button
                  type="button"
                  onClick={() => setKeepDates(true)}
                  className="underline hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                >
                  {t('keepDates', { dates: viewDatesLabel ?? '' })}
                </button>
              )}
            </div>
          )}
        </div>
      </form>
    </Modal>
  )
}
