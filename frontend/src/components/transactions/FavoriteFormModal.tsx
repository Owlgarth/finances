import { useId, useState } from 'react'
import toast from 'react-hot-toast'
import { AlertCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import Modal from '../common/Modal'
import SegmentedControl from '../common/SegmentedControl'
import Select from '../common/Select'
import Switch from '../common/Switch'
import { useAccounts, useWorkspaceCategories } from '../../hooks/useDomain'
import { useCreateFavorite, useUpdateFavorite } from '../../hooks/useFavorites'
import type { FavoriteInput } from '../../api/client'
import type { Favorite } from '../../types'
import { getApiErrorMessage } from '../../utils/errors'
import { normalizeAmountInput, parseAmountNumber } from '../../utils/amountInput'
import { NO_ACCOUNT } from '../../utils/accountSelect'
import { NO_CATEGORY } from '../../utils/categorySelect'
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../common/formStyles'

/** The /new form's values, snapshotted by the host when Save-as-favorite is
 *  pressed. The display names ride along so the read-only summary can name
 *  what will be saved without re-resolving ids. */
export interface FavoriteDefaults {
  name: string
  type: 'income' | 'expense'
  description: string
  amount: string | null
  account_id: number | null
  account_name: string | null
  category_id: number | null
  category_name: string | null
  note: string
}

interface FavoriteFormModalProps {
  /** Edit mode when present: every field seeds from the stored favorite. */
  favorite?: Favorite | null
  /** Create mode (from the /new form): the field snapshot. Props contract:
   *  exactly one of favorite/defaults is set. */
  defaults?: FavoriteDefaults | null
  onClose: () => void
}

/** Payload-seam guard for a favorite's account/category reference. The edit
 *  form's Selects list active rows only, so a row archived after the favorite
 *  was made leaves the stored id without a matching option: the stale id
 *  would still ride the save, and the backend rejects the whole update with
 *  a 404. Clear such an id to null - but only once `fresh` confirms the
 *  active list was fetched on this mount; while that fetch is in flight or
 *  errored the id is sent unchanged and the backend stays the validator, so
 *  a save never silently clears a valid reference. */
function dropArchivedRef(id: number | null, loaded: boolean, activeRows: { id: number }[]): number | null {
  if (id === null) return null
  if (!loaded) return id
  return activeRows.some((row) => row.id === id) ? id : null
}

/**
 * Shared save/edit form for personal favorites. Mount-per-use modal shape:
 * fields seed from the props in the useState initializers, so the caller
 * must render this component ONLY while the form is open (unmount on
 * close) - that remount is what re-seeds state for the next session, with
 * zero open-effects. Create mode (from the record form) exposes only the
 * name and the include-amount toggle; everything else is the read-only
 * summary of what will be saved. Edit mode (the manage section) exposes
 * every field - the update is a full replace.
 */
export default function FavoriteFormModal({ favorite, defaults, onClose }: FavoriteFormModalProps) {
  const { t } = useTranslation('transactions')
  const isEdit = !!favorite
  // Both lists refetch on mount (both modal modes: the mapping below is a
  // no-op in create mode): the archived-reference decisions must run against
  // what is active NOW, not against a cache entry a recent navigation left
  // inside the app-wide 5-min staleTime.
  const { data: accounts = [], isSuccess: accountsLoaded, isFetchedAfterMount: accountsFetchedAfterMount } = useAccounts(false, { refetchOnMount: 'always' })
  const { data: workspaceCategories = [], isSuccess: categoriesLoaded, isFetchedAfterMount: categoriesFetchedAfterMount } = useWorkspaceCategories(false, { refetchOnMount: 'always' })
  // "Fresh" = this mount's fetch settled with success. isSuccess alone is
  // true for a plain cache hit, and isFetchedAfterMount also flips true when
  // the mount fetch FAILS (an error counts as fetched), so neither alone
  // proves the list current. Until then ids render and save unchanged and
  // the backend stays the validator.
  const accountsFresh = accountsLoaded && accountsFetchedAfterMount
  const categoriesFresh = categoriesLoaded && categoriesFetchedAfterMount

  // Prefill via lazy initializers, not open-effects (see docblock). Create
  // prefill: the record form's snapshot (the name seeds from its
  // description); edit prefill: the favorite's own fields.
  const [name, setName] = useState(() => (isEdit ? favorite!.name : defaults!.name))
  const [type, setType] = useState<'income' | 'expense'>(() =>
    isEdit ? (favorite!.type as 'income' | 'expense') : defaults!.type,
  )
  const [description, setDescription] = useState(() =>
    isEdit ? favorite!.description : defaults!.description,
  )
  const [includeAmount, setIncludeAmount] = useState(() =>
    isEdit ? favorite!.amount !== null : defaults!.amount !== null,
  )
  const [amount, setAmount] = useState(() => (isEdit ? (favorite!.amount ?? '') : (defaults!.amount ?? '')))
  const [accountId, setAccountId] = useState<number | null>(() =>
    isEdit ? favorite!.account_id : defaults!.account_id,
  )
  const [categoryId, setCategoryId] = useState<number | null>(() =>
    isEdit ? favorite!.category_id : defaults!.category_id,
  )
  const [note, setNote] = useState(() => (isEdit ? (favorite!.note ?? '') : defaults!.note))
  // Field-level errors (shown under the input); cleared on typing.
  const [nameError, setNameError] = useState(false)
  // The form's id: the pinned footer's submit button associates with the form
  // through it, because the footer slot renders outside the form element that
  // wraps the fields. Enter in any field still submits.
  const formId = useId()
  const [descriptionError, setDescriptionError] = useState(false)
  const [amountError, setAmountError] = useState(false)

  const createMutation = useCreateFavorite()
  const updateMutation = useUpdateFavorite()
  const pending = createMutation.isPending || updateMutation.isPending

  // Sentinel-first option lists (Select cannot hold a null value; the
  // sentinel maps back to null on change). Active rows only - a favorite
  // referencing a row archived since it was made shows the sentinel label
  // for it once the fresh list confirms the row is gone (the select-value
  // mapping below), and the next save clears the reference then too (see
  // dropArchivedRef).
  const accountOptions = [
    { value: NO_ACCOUNT, label: t('noAccount') },
    ...accounts.map((a) => ({ value: a.id, label: `${a.name} (${a.currency_code})` })),
  ]
  const categoryOptions = [
    { value: NO_CATEGORY, label: t('form.uncategorized') },
    ...workspaceCategories.map((c) => ({ value: c.id, label: c.name })),
  ]

  // A stored id the fresh list cannot resolve (its row was archived since
  // the favorite was made) would render Select's blank no-match trigger;
  // it maps to the sentinel instead - the display twin of dropArchivedRef.
  // Until the fresh list arrives the id renders unchanged: absence is not
  // yet knowable, and blank beats a wrong "No account" flash for a row
  // created in another tab moments ago.
  const accountSelectValue =
    accountId !== null && accountsFresh && !accounts.some((a) => a.id === accountId)
      ? NO_ACCOUNT
      : (accountId ?? NO_ACCOUNT)
  const categorySelectValue =
    categoryId !== null && categoriesFresh && !workspaceCategories.some((c) => c.id === categoryId)
      ? NO_CATEGORY
      : (categoryId ?? NO_CATEGORY)

  // Read-only create summary: type, description, account, category from the
  // snapshot. An empty description cannot produce a favorite (the backend
  // rejects it), so the summary is replaced by the fix-it hint and Save
  // stays disabled.
  const canSave = name.trim() !== '' && description.trim() !== ''
  const summary = defaults
    ? [
        defaults.type === 'income' ? t('type.income') : t('type.expense'),
        defaults.description,
        defaults.account_name ?? t('noAccount'),
        defaults.category_name ?? t('form.uncategorized'),
      ]
        .filter((part) => part !== '')
        .join(', ')
    : ''

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmedName = name.trim()
    const trimmedDescription = description.trim()
    const normalizedAmount = includeAmount ? normalizeAmountInput(amount) : null
    const amountOk = !includeAmount || (normalizedAmount !== null && (parseAmountNumber(normalizedAmount) ?? 0) > 0)
    setNameError(trimmedName === '')
    setDescriptionError(trimmedDescription === '')
    setAmountError(!amountOk)
    if (trimmedName === '' || trimmedDescription === '' || !amountOk) return
    // Toasts + close live here (the data hooks own only cache invalidation):
    // per-call callbacks, so the copy sits with the component that owns the
    // namespace. The backend's duplicate-name 400 and non-positive-amount
    // 422 arrive as translated details via getApiErrorMessage.
    const payload: FavoriteInput = {
      name: trimmedName,
      type,
      description: trimmedDescription,
      amount: normalizedAmount,
      // Both modes map through the seam; create mode's ids come from the
      // /new form's active pools, so the mapping is a no-op there.
      account_id: dropArchivedRef(accountId, accountsFresh, accounts),
      category_id: dropArchivedRef(categoryId, categoriesFresh, workspaceCategories),
      note: note.trim() || null,
    }
    if (isEdit) {
      updateMutation.mutate(
        { id: favorite!.id, data: payload },
        {
          onSuccess: () => {
            toast.success(t('favorites.saved'))
            onClose()
          },
          onError: (error) => toast.error(getApiErrorMessage(error, t('favorites.saveFailed'))),
        },
      )
    } else {
      createMutation.mutate(payload, {
        onSuccess: () => {
          toast.success(t('favorites.saved'))
          onClose()
        },
        onError: (error) => toast.error(getApiErrorMessage(error, t('favorites.saveFailed'))),
      })
    }
  }

  return (
    // size="sm" - a short prompt; `open` hardcoded: mount-per-use, the
    // caller's conditional render IS the open state.
    <Modal
      open
      onClose={onClose}
      size="sm"
      className="p-6"
      title={isEdit ? t('favorites.editTitle') : t('favorites.saveTitle')}
      footer={
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} disabled={pending} className={secondaryButtonClass}>
            {t('form.cancel')}
          </button>
          <button type="submit" form={formId} disabled={pending || (!isEdit && !canSave)} className={primaryButtonClass}>
            {pending ? t('form.saving') : t('form.save')}
          </button>
        </div>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="space-y-4">
        {/* Name. maxLength mirrors the backend's 100-char cap. */}
        <div>
          <label htmlFor="favorite-name" className={labelClass}>{t('favorites.nameLabel')}</label>
          <input
            id="favorite-name"
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              if (nameError) setNameError(false)
            }}
            maxLength={100}
            className={nameError ? `${inputClass} bg-negative-bg border-negative ring-1 ring-negative` : inputClass}
            placeholder={t('favorites.namePlaceholder')}
          />
          {nameError && (
            <div role="alert" className="mt-1 flex items-center gap-1 text-[11px] text-negative font-medium">
              <AlertCircle size={12} className="shrink-0" />
              <span>{t('favorites.nameRequired')}</span>
            </div>
          )}
        </div>

        {isEdit && (
          <>
            <div>
              <label className={labelClass}>{t('form.typeLabel')}</label>
              <SegmentedControl
                value={type}
                onChange={setType}
                aria-label={t('form.typeAria')}
                options={[
                  { value: 'expense' as const, label: t('type.expense') },
                  { value: 'income' as const, label: t('type.income'), tone: 'positive' as const },
                ]}
              />
            </div>

            {/* Description. maxLength mirrors the backend's 500-char cap. */}
            <div>
              <label htmlFor="favorite-description" className={labelClass}>{t('form.descriptionLabel')}</label>
              <input
                id="favorite-description"
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value)
                  if (descriptionError) setDescriptionError(false)
                }}
                maxLength={500}
                className={descriptionError ? `${inputClass} bg-negative-bg border-negative ring-1 ring-negative` : inputClass}
              />
              {descriptionError && (
                <div role="alert" className="mt-1 flex items-center gap-1 text-[11px] text-negative font-medium">
                  <AlertCircle size={12} className="shrink-0" />
                  <span>{t('form.descriptionRequired')}</span>
                </div>
              )}
            </div>

            <div>
              <label htmlFor="favorite-account" className={labelClass}>{t('form.accountLabel')}</label>
              <Select
                id="favorite-account"
                value={accountSelectValue}
                onChange={(v) => setAccountId(v === NO_ACCOUNT ? null : v)}
                options={accountOptions}
                aria-label={t('form.accountAria')}
                className="w-full"
              />
            </div>

            <div>
              <label htmlFor="favorite-category" className={labelClass}>{t('form.categoryLabel')}</label>
              <Select
                id="favorite-category"
                value={categorySelectValue}
                onChange={(v) => setCategoryId(v === NO_CATEGORY ? null : v)}
                options={categoryOptions}
                aria-label={t('form.categoryAria')}
                className="w-full"
              />
            </div>

            <div>
              <label htmlFor="favorite-note" className={labelClass}>{t('form.noteLabel')}</label>
              <textarea
                id="favorite-note"
                rows={2}
                maxLength={2000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className={inputClass}
              />
            </div>
          </>
        )}

        {/* Include amount: on when a value will be saved. The amount input
            renders in both modes while the toggle is on - create mode
            snapshots the form's amount, and a value that fails validation
            must stay fixable. */}
        <label className="inline-flex items-center gap-3 cursor-pointer">
          <Switch
            checked={includeAmount}
            onChange={setIncludeAmount}
            aria-label={t('favorites.includeAmount')}
          />
          <span className="text-xs text-text">{t('favorites.includeAmount')}</span>
        </label>
        {includeAmount && (
          <div>
            <label htmlFor="favorite-amount" className={labelClass}>{t('form.amountLabel')}</label>
            <input
              id="favorite-amount"
              type="text"
              inputMode="decimal"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value)
                if (amountError) setAmountError(false)
              }}
              className={amountError ? `${inputClass} bg-negative-bg border-negative ring-1 ring-negative` : inputClass}
            />
            {amountError && (
              <div role="alert" className="mt-1 flex items-center gap-1 text-[11px] text-negative font-medium">
                <AlertCircle size={12} className="shrink-0" />
                <span>{t('favorites.amountInvalid')}</span>
              </div>
            )}
          </div>
        )}

        {/* Read-only create summary: what the favorite will fill. */}
        {!isEdit && (
          <div className="text-[11px] leading-relaxed text-text-muted">
            {canSave ? <p>{t('favorites.willSave', { values: summary })}</p> : <p>{t('favorites.needDescription')}</p>}
          </div>
        )}
      </form>
    </Modal>
  )
}
