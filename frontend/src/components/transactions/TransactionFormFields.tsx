import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { AlertCircle, Split } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import SegmentedControl from '../common/SegmentedControl'
import Switch from '../common/Switch'
import Select from '../common/Select'
import TagInput from '../common/TagInput'
import Disclosure from '../common/Disclosure'
import DateQuickPick from '../common/DateQuickPick'
import AmountField from './AmountField'
import TransactionItemsList from './TransactionItemsList'
import CurrencyPicker from '../currencies/CurrencyPicker'
import AddCurrenciesSheet from '../currencies/AddCurrenciesSheet'
import { listboxPanelClass } from '../common/listboxParts'
import { controlHeightClass, inputClass, labelClass, secondaryButtonClass } from '../common/formStyles'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { usePermissions } from '../../hooks/usePermissions'
import { NO_ACCOUNT } from '../../utils/accountSelect'
import { SIGN_PREFIX } from '../../utils/amountStyle'
import { NO_ADJUSTMENT, type UseTransactionFormReturn } from '../../hooks/useTransactionForm'
import { formatAmount } from '../../utils/format'
import { emptyRow } from '../../utils/transactionItems'
import CategoryPicker from '../categories/CategoryPicker'

/** Visual order of the invalidatable fields (amount, account, currency,
 *  description, original amount) - after a submit attempt the first invalid
 *  field in THIS order receives focus, not the first in DOM order. The
 *  account sits above the currency: the pick carries the currency, so the
 *  account is chosen first. */
const FIELD_ORDER = ['amount', 'accountId', 'currencyCode', 'description', 'originalAmount'] as const
type FieldKey = (typeof FIELD_ORDER)[number]

/** DOM ids for focus-first-invalid: natives and Select triggers alike -
 *  Select forwards no ref, but its id prop lands on the trigger button.
 *  The amount id is the amount input's; the currency id is the currency
 *  row's own Select (it renders below the account pick, not inside the
 *  amount row). */
const FIELD_IDS: Record<FieldKey, string> = {
  amount: 'tx-amount',
  currencyCode: 'tx-amount-currency',
  description: 'tx-desc',
  accountId: 'tx-account',
  originalAmount: 'tx-original-amount',
}

/** The control a field's focus lands on, per render state. The currency
 *  field is the one state-dependent entry: with its picker rendered, focus
 *  takes the picker trigger's id; rendered as text (the currency follows
 *  the account, or a single enabled currency) it has no control at all,
 *  and the pick that actually sets the currency is the account select -
 *  focus lands there instead of no-oping on a missing id. */
const fieldFocusId = (key: FieldKey, currencyAsText: boolean): string =>
  key === 'currencyCode' && currencyAsText ? FIELD_IDS.accountId : FIELD_IDS[key]

/** The review seam's field keys, hoisted: the i18n lint flags literal
 *  arguments of calls inside JSX expression containers (the same reason
 *  the error rows resolve in the body), so the wrap sites pass members. */
const FORM_KEYS = {
  amount: 'amount',
  date: 'date',
  description: 'description',
  items: 'items',
  account: 'account',
  category: 'category',
} as const

/** Focus order for the shared-fields variant: the host owns the amount
 *  row above this component, so the chain starts at the account
 *  select. */
const SHARED_FIELD_ORDER = ['accountId', 'currencyCode', 'description', 'originalAmount'] as const

/** The fields a host can wrap for review: one key per field this component
 *  renders as a unit. The amount key is the whole amount row; the currency
 *  renders as its own row below the account pick (it follows the account)
 *  and is outside every wrap. `account` and `category` are the two
 *  side-by-side pick cells, for a host that adds a note under a pick. */
export type TransactionFormKey = 'amount' | 'date' | 'description' | 'items' | 'account' | 'category'

interface Props {
  /** The transaction form hook's full return value. Host-agnostic: the
   *  /new page and the transactions list's create panel both call
   *  useTransactionForm and pass the result down - the component renders
   *  fields, owns no form state, and hosts no form modal (its only
   *  overlay is the add-currency sheet behind the picker's action row).
   *  The host remounts it via a React key (keyed on form.sessionKey): the
   *  remount is the reset for this component's local state (the
   *  More-details userClosed latch, the note-focus one-shot ref, the
   *  touched map) and re-fires the amount input's per-open autoFocus. */
  form: UseTransactionFormReturn
  /** When true the host renders the type/amount/date rows above this
   *  component (the /new shared rows) and this component drops its own -
   *  the modal passes nothing and keeps its full layout. */
  sharedFields?: boolean
  /** True after the host observed a failed submit: every field error
   *  shows (first-blur-then-keystroke otherwise). Read only in the
   *  sharedFields variant - the modal keys the same timing on the hook's
   *  own submit counter. */
  showAllErrors?: boolean
  /** Bumped by the host after a failed submit whose first invalid field
   *  lives inside this component - focuses it. 0 = no request. */
  focusInvalidTick?: number
  /** Review seam for a host that flags fields: called once per wrappable
   *  field with its key and the field's rendered subtree, returning what
   *  renders in its place. Absent, every field renders as before. */
  wrapField?: (field: TransactionFormKey, content: ReactNode) => ReactNode
  /** `aria-describedby` id per wrappable field, set on the field's control
   *  so a wrapper's note can describe it. An absent key adds nothing. */
  fieldDescribedBy?: Partial<Record<TransactionFormKey, string>>
  /** Hides the balance-adjustment switch, for a host whose record can only
   *  be an expense or an income. */
  hideAdjustment?: boolean
  /** Leaves out the split by category: a host that renders its own editor
   *  from the same rows passes it, so one rows state never drives two
   *  editors. */
  hideItems?: boolean
  /** Renders in the Category grid cell in place of the Select, label and
   *  cell untouched: a host whose items carry the categorization passes a
   *  button that leads to them. Absent, the Select stays. */
  categoryControl?: ReactNode
  /** False leaves the amount input without its per-open autoFocus: a host
   *  that keeps the focus somewhere else while the form arrives late (the
   *  receipt queue's selected row at 1024+) passes it. True, the amount
   *  input takes the focus on mount at non-touch widths, as before. */
  focusAmountOnMount?: boolean
  /** Opens the host's save-as-favorite prompt with the form's current
   *  values. Absent, the button does not render - hosts that cannot save
   *  favorites (the receipt forms) stay unchanged. This component owns no
   *  state and never imports Modal; the prompt lives with the host. */
  onSaveFavorite?: () => void
}

export default function TransactionFormFields({
  form,
  sharedFields = false,
  showAllErrors = false,
  focusInvalidTick = 0,
  wrapField,
  fieldDescribedBy,
  hideAdjustment = false,
  hideItems = false,
  categoryControl,
  focusAmountOnMount = true,
  onSaveFavorite,
}: Props) {
  const { t } = useTranslation('transactions')
  const isTouch = useIsTouch()
  const descListId = useId()
  const adjustmentOn = form.type === 'adjustment'
  // The add-in-place gate: the picker's action row renders for owners and
  // admins only, opening this component's single-mode add sheet.
  const { canManageCurrencies } = usePermissions()
  const [addCurrencyOpen, setAddCurrencyOpen] = useState(false)

  // Review seam: with no wrapper a field renders exactly as before.
  const wrap = (field: TransactionFormKey, content: ReactNode): ReactNode =>
    wrapField ? wrapField(field, content) : content
  // Described-by ids resolved once, like the error rows: the JSX reads
  // members off one body-level object instead of chaining off the
  // optional prop at every field.
  const describedBy: Partial<Record<TransactionFormKey, string>> = fieldDescribedBy ?? {}

  // More-details open state, derived-until-touched: closed by default; open
  // while any inside value is set OR the user opened it, unless the user
  // closed it (a manual close stays closed even with values inside - they
  // stay in state, just hidden). Every control that SETS an inside value
  // lives inside the disclosure, so value-derived openness cannot fight the
  // user's latch; the sessionKey remount resets both arms between sessions.
  const [userOpened, setUserOpened] = useState(false)
  const [userClosed, setUserClosed] = useState(false)
  const hasInsideValues =
    form.note !== '' ||
    form.pendingTags.length > 0 ||
    form.otherCurrency ||
    adjustmentOn
  // The split lives with the category it refines, not in More details.
  const canSplit = !hideItems && !adjustmentOn
  const splitOn = canSplit && form.pendingRows.length > 0
  const moreOpen = (userOpened || hasInsideValues) && !userClosed

  // Note-focus machinery: a one-shot flag set in the Disclosure toggle and
  // consumed by the effect below - distinguishes a user-initiated expansion
  // (focus the note) from the derived pre-expanded path, which must leave
  // the amount field's autoFocus in charge. Focus-only effect, no setState.
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const openedByUserRef = useRef(false)
  useEffect(() => {
    if (!moreOpen || !openedByUserRef.current) return
    openedByUserRef.current = false
    if (!isTouch) noteRef.current?.focus()
  }, [moreOpen, isTouch])

  // Inline-error display gate: an error shows after its field's first
  // invalid USER blur (touched, via markTouched) or after any submit
  // attempt; once shown it tracks every keystroke because form.errors
  // re-derives every render. The modal path keys on the hook's submit
  // counter; a sharedFields host passes its own latch (it resets after a
  // successful save-and-add-another, which the counter cannot express).
  // The submit toasts remain the gate; these are display-only.
  const [touched, setTouched] = useState<Partial<Record<FieldKey, boolean>>>({})

  // Save-and-add-another clears the form without a remount (the /new page
  // keys this component on sessionKey, which a reset does not change), so
  // the touched map follows the hook's reset tick: the fresh form's errors
  // wait for their own blurs, exactly like the host's showAllErrors reset.
  // Render-adjust (setState during render, the sanctioned shape for resets
  // no single event handler observes): the write lands on the consumed
  // tick, so it disproves its own guard on the re-render and StrictMode is
  // idempotent for free; a sessionKey remount re-initializes both states.
  const [consumedResetCount, setConsumedResetCount] = useState(form.resetCount)
  if (consumedResetCount !== form.resetCount) {
    setConsumedResetCount(form.resetCount)
    setTouched({})
  }

  // Only USER-initiated blurs mark a field touched. On a pristine desktop
  // open the amount input's autoFocus focus is immediately stolen by the
  // modal panel's focus capture (useOverlay focuses the panel wrapper
  // right after mount - twice under dev StrictMode's double effect run),
  // and latching that programmatic blur would greet every fresh open with
  // "Amount is required". Arm the latch on the first real user input after
  // mount: focusing or leaving a field always takes a pointer or key
  // event, so every blur that can follow one is a user blur, while the
  // mount-time steals precede any input. One-way ref, no re-render; the
  // sessionKey remount re-arms it per open.
  //
  // A window or browser-chrome switch also blurs the focused field
  // without the user doing anything here, and after the arm is set that
  // blur would pass the check above. hasFocus gates it: it is false
  // exactly while focus sits outside the document, so a blur received
  // then is never one the user made inside the form.
  const userInteractedRef = useRef(false)
  useEffect(() => {
    const mark = () => {
      userInteractedRef.current = true
    }
    document.addEventListener('pointerdown', mark, true)
    document.addEventListener('keydown', mark, true)
    return () => {
      document.removeEventListener('pointerdown', mark, true)
      document.removeEventListener('keydown', mark, true)
    }
  }, [])
  const markTouched = (key: FieldKey) => {
    if (!document.hasFocus()) return
    if (!userInteractedRef.current) return
    setTouched((prev) => ({ ...prev, [key]: true }))
  }
  const showAll = sharedFields ? showAllErrors : form.submitCount > 0
  const showError = (key: FieldKey): string | undefined =>
    (touched[key] || showAll) && form.errors[key] ? form.errors[key] : undefined
  const errorInput = (key: FieldKey): string =>
    showError(key) ? 'bg-negative-bg border-negative ring-1 ring-negative ' : ''
  // The error row renders only when its message is shown, so an errorless
  // field ends at its control and the content below sits at its natural
  // height. A late error (first invalid blur, failed submit) shifts the
  // content below the field down by the row's height - deliberate, not a
  // slot to re-add.
  const fieldError = (key: FieldKey) => {
    const message = showError(key)
    if (!message) return null
    return (
      <div role="alert" className="mt-1 flex items-center gap-1 text-[11px] text-negative font-medium">
        <AlertCircle size={12} className="shrink-0" />
        <span>{message}</span>
      </div>
    )
  }
  // Hoisted: the rule flags literal arguments of calls inside JSX
  // expression containers, so the native fields resolve their error
  // rows in the body and the JSX embeds the result.
  const amountError = showError('amount')
  const currencyError = showError('currencyCode')
  // The currency-as-text row's error line: with the currency rendered as
  // plain text there is no control to focus or style, so without a row a
  // null currency on submit surfaces nowhere (the focus lands on the
  // account select instead and /new suppresses the validation toast). The
  // picker branch carries its message through CurrencyPicker's own error
  // row.
  const currencyTextError = fieldError('currencyCode')
  const descriptionError = fieldError('description')
  const originalAmountError = fieldError('originalAmount')
  // The currency-as-text row: with a real account picked, the currency
  // follows the account, so the field reads as "CODE, from NAME" with no
  // control to pick at. An account missing from the option list (archived
  // since the row was saved) degrades to the bare code - the figure the
  // locked select used to show. "No account" (or nothing picked) brings
  // the select back.
  const currencyLocked = form.accountId !== null
  const pickedAccountLabel = form.accountSelectOptions.find((o) => o.value === form.accountId)?.label
  const pickedAccountName = typeof pickedAccountLabel === 'string' ? pickedAccountLabel : undefined
  const currencyText = currencyLocked
    ? pickedAccountName !== undefined
      ? t('form.currencyFromAccount', { code: form.currencyCode ?? '', account: pickedAccountName })
      : (form.currencyCode ?? '')
    : ''
  // The currency field reads as text with no control when the currency is
  // locked to the account, or exactly one currency is enabled (nothing to
  // pick at). One condition drives both the row branch below and the
  // focus resolution, so focus can never chase a control that is not
  // rendered.
  const currencyAsText = currencyLocked || form.currencies.length === 1
  // The other-currency facet's pickable rows: every enabled currency except
  // the record's own - the facet exists to name a DIFFERENT currency.
  const otherCurrencies = form.currencies.filter((c) => c.code !== form.currencyCode)
  // The chosen suggestion's last amount as a muted text button. Fills the
  // amount ONLY on tap - never automatic. Byte-equivalent copy of the one
  // in pages/NewTransactionPage.tsx (two consumers; extract at the third).
  // Button idiom per the account form's add-currency bridge: a muted text
  // button that fills one field and never pretends to be a link.
  const lastAmount = form.lastAmountHint
  const lastAmountHint =
    lastAmount !== null ? (
      <button
        type="button"
        onClick={() => form.setAmount(lastAmount)}
        className="mt-1 inline-flex items-center gap-1 text-xs text-text-muted hover:text-text transition-colors touch-hit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus rounded-sm"
      >
        {t('form.lastAmountLabel')}{' '}
        <span className="font-mono font-medium tabular-nums">{formatAmount(lastAmount)}</span>
      </button>
    ) : undefined

  // Focus the first invalid field after a submit attempt: focus-only effect
  // keyed on the submit tick - the same sanctioned shape as Register's
  // failed-submit focus. A sharedFields host drives focus itself (the
  // amount row and the save button are page-owned), so this fires only in
  // the modal layout.
  useEffect(() => {
    if (sharedFields || form.submitCount === 0) return
    const firstInvalid = FIELD_ORDER.find((key) => !!form.errors[key])
    if (firstInvalid) document.getElementById(fieldFocusId(firstInvalid, currencyAsText))?.focus()
    // Errors are read as of the post-submit render; re-running on their
    // identity would refocus on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.submitCount])

  // Shared-fields host path: the page bumps the tick after a failed
  // submit whose first invalid field lives here. One-shot ref latch -
  // consumed, never re-fired for the same tick. DOM-only effect.
  const lastFocusTick = useRef(0)
  useEffect(() => {
    if (focusInvalidTick === lastFocusTick.current) return
    lastFocusTick.current = focusInvalidTick
    const firstInvalid = SHARED_FIELD_ORDER.find((key) => !!form.errors[key])
    if (firstInvalid) document.getElementById(fieldFocusId(firstInvalid, currencyAsText))?.focus()
  }, [focusInvalidTick, form.errors, currencyAsText])

  // Balance-adjustment toggle: ON switches the type to adjustment (delta
  // label + required account); OFF restores the previous expense/income
  // type. An edited adjustment falls back to expense - its true previous
  // type is unknowable.
  const [previousType, setPreviousType] = useState<'expense' | 'income'>('expense')
  const handleAdjustmentToggle = (on: boolean) => {
    if (on) {
      if (!adjustmentOn) setPreviousType(form.type === 'adjustment' ? previousType : form.type)
      form.setType('adjustment')
    } else {
      form.setType(previousType)
    }
  }

  const signPrefix = SIGN_PREFIX[form.type as 'expense' | 'income']
  // While adjustment is on, no segment may read selected: '' matches no
  // option, so every segment renders aria-checked={false} with tabIndex -1
  // (a radiogroup with no checked radio and no tab stop) and the control is
  // disabled - the switch row carries the state.
  const segmentValue = (adjustmentOn ? '' : form.type) as 'expense' | 'income'

  return (
    <>
      {/* Shared-fields hosts render the type/amount/date rows above this
              component; the modal layout renders them here. */}
      {!sharedFields && (
        <>
          {/* 1. Type: Expense / Income segmented control (Transfer arrives with
              the transfer flow). Income uses the positive tone. */}
          <div>
            <label className={labelClass}>{t('form.typeLabel')}</label>
            <SegmentedControl
              value={segmentValue}
              onChange={(v) => {
                form.setType(v)
                // Suggestions are per-type: the panel stays closed until the new
                // type's list arrives and the user interacts again.
                form.setHighlighted(-1)
                form.setSuggestionsOpen(false)
              }}
              disabled={adjustmentOn}
              aria-label={t('form.typeAria')}
              options={[
                { value: 'expense', label: t('type.expense') },
                { value: 'income', label: t('type.income'), tone: 'positive' },
              ]}
            />
          </div>

          {/* 2. Amount with sign prefix. The currency leaves the amount row -
              it follows the account, so it renders as its own row below the
              account pick (the shared AmountField row; its docblock carries
              the width-class rule). */}
          {wrap(
            FORM_KEYS.amount,
            <AmountField
              id="tx-amount"
              label={adjustmentOn ? t('form.deltaAmountLabel') : t('form.amountLabel')}
              value={form.amount}
              onChange={form.setAmount}
              signPrefix={signPrefix}
              error={amountError}
              hint={lastAmountHint}
              autoFocus={!isTouch && focusAmountOnMount}
              onBlur={() => markTouched('amount')}
              aria-describedby={describedBy.amount}
            />,
          )}

          {/* 3. Date: quick picks replace the DatePicker field. */}
          {wrap(
            FORM_KEYS.date,
            <div>
              <label className={labelClass}>{t('form.dateLabel')}</label>
              <DateQuickPick value={form.date} onChange={form.setDate} aria-describedby={describedBy.date} />
            </div>,
          )}
        </>
      )}

      {/* 4. Account + Category side by side. While adjustment is on: the
             Category half hides, Account spans the row and becomes required
             (the option list drops the No-account sentinel and submit
             validates; the * marks it). */}
      <div className="grid grid-cols-2 gap-3">
        {wrap(
          FORM_KEYS.account,
          <div className={adjustmentOn ? 'col-span-2' : ''}>
            <label htmlFor="tx-account" className={labelClass}>
              {t('form.accountLabel')} {adjustmentOn && <span className="text-negative">*</span>}
            </label>
            <Select
              id="tx-account"
              value={form.accountId ?? NO_ACCOUNT}
              onChange={(v) => {
                form.markPrefillTouched('account')
                form.handleAccountChange(v)
              }}
              options={form.accountSelectOptions}
              placeholder={t('form.selectAccount')}
              aria-label={t('form.accountAria')}
              error={showError('accountId')}
              className="w-full"
            />
          </div>,
        )}
        {!adjustmentOn &&
          wrap(
            FORM_KEYS.category,
            <div>
              <label className={labelClass}>{t('form.categoryLabel')}</label>
              {categoryControl ?? (
                <CategoryPicker
                  value={form.categoryId}
                  onChange={(id) => {
                    form.markPrefillTouched('category')
                    form.setCategoryId(id)
                  }}
                  storedCategory={form.storedCategory}
                  className="w-full"
                />
              )}
              {canSplit && !splitOn && (
                <button
                  type="button"
                  onClick={() => form.setPendingRows([emptyRow()])}
                  className="mt-1 inline-flex items-center gap-1 rounded-sm text-xs font-medium text-primary hover:text-primary-hover touch-hit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                >
                  <Split size={14} strokeWidth={1.5} aria-hidden="true" /> {t('items.start')}
                </button>
              )}
            </div>,
          )}
      </div>

      {splitOn &&
        wrap(
          FORM_KEYS.items,
          <section aria-labelledby="tx-split-title" className="space-y-2">
            <div>
              <h2 id="tx-split-title" className={labelClass}>{t('items.title')}</h2>
              {/* Without a category the list says what to do first. */}
              {form.categoryId !== null && <p className="text-xs text-text-muted">{t('items.intro')}</p>}
            </div>
            <TransactionItemsList
              rows={form.pendingRows}
              onChange={form.setPendingRows}
              amount={form.amount}
              currencyCode={form.currencyCode}
              categoryOptions={form.categoryOptions}
              transactionCategoryId={form.categoryId}
              restCategoryId={form.restCategoryId}
              onRestCategoryIdChange={form.setRestCategoryId}
            />
          </section>,
        )}

      {/* 5. Currency: the picked account carries the currency, so the field
          reads as text with nothing to pick at; choosing "No account" (or
          nothing yet) brings the select back and the currency is chosen by
          hand. With exactly one shown currency there is also nothing to
          pick at - the code reads as text and the picker (with its
          add-currency action) stays out of the form. */}
      <div>
        <label htmlFor="tx-amount-currency" className={labelClass}>{t('form.currencyLabel')}</label>
        {currencyAsText ? (
          <>
            <p className="py-1.5 text-sm font-mono text-text">
              {currencyLocked ? currencyText : form.currencies[0].code}
            </p>
            {currencyTextError}
          </>
        ) : (
          <CurrencyPicker
            id="tx-amount-currency"
            mode="single"
            value={form.currencyCode}
            onChange={form.setCurrencyCode}
            currencies={form.currencies}
            placeholder={t('form.currencyPlaceholder')}
            aria-label={t('form.currencyAria')}
            error={currencyError}
            onAdd={canManageCurrencies ? () => setAddCurrencyOpen(true) : undefined}
            className="w-full"
          />
        )}
      </div>

      {/* 6. Description combobox (moved verbatim from the modal; state and
             keyboard handler are hook-side). */}
      {wrap(
        FORM_KEYS.description,
        <div>
          <label htmlFor="tx-desc" className={labelClass}>{t('form.descriptionLabel')}</label>
          <div className="relative">
            <input
              id="tx-desc"
              value={form.description}
              onChange={(e) => {
                form.setDescription(e.target.value)
                // Re-filtering moves the rows; a stale highlight could point
                // past the end of the shrunken list.
                form.setHighlighted(-1)
              }}
              onFocus={() => form.setSuggestionsOpen(true)}
              // Delayed close: clicking a suggestion row blurs the input first -
              // closing synchronously would unmount the row before the click lands.
              onBlur={() => {
                markTouched('description')
                setTimeout(() => form.setSuggestionsOpen(false), 150)
              }}
              onKeyDown={form.handleDescriptionKeyDown}
              className={`${inputClass} ${errorInput('description')}`}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={form.showSuggestions}
              aria-controls={form.showSuggestions ? descListId : undefined}
              aria-activedescendant={form.highlighted >= 0 ? `${descListId}-opt-${form.highlighted}` : undefined}
              aria-describedby={describedBy.description}
            />
            {form.showSuggestions && (
              // max-w-full caps the fit-widest panel at the field's width.
              <div id={descListId} role="listbox" aria-label={t('form.frequentAria')} className={listboxPanelClass + ' max-w-full'}>
                {form.suggestions.map((s, i) => (
                  <button
                    key={s.description}
                    id={`${descListId}-opt-${i}`}
                    type="button"
                    role="option"
                    aria-selected={i === form.highlighted}
                    tabIndex={-1}
                    onClick={() => {
                      form.applySuggestion(s)
                    }}
                    className={
                      'w-full flex items-center px-2 text-left text-xs text-text transition-colors ' +
                      `${controlHeightClass} ` +
                      (i === form.highlighted ? 'bg-surface-hover ' : 'hover:bg-surface-hover ')
                    }
                  >
                    {/* Wraps instead of truncating: a suggestion is an
                        option label, and a clipped one is unreadable. */}
                    <span className="min-w-0 break-words">{s.description}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {descriptionError}
        </div>,
      )}

      {/* 7. More details: everything optional behind one disclosure, closed
             by default, auto-open while a prefilled value lives inside. */}
      <Disclosure
        title={t('form.moreDetails')}
        open={moreOpen}
        onToggle={() => {
          if (moreOpen) {
            setUserOpened(false)
            setUserClosed(true)
          } else {
            setUserOpened(true)
            setUserClosed(false)
            openedByUserRef.current = true
          }
        }}
      >
        <div className="space-y-4 pt-1">
          {/* Note (textarea replaces the old swap-in note disclosure). */}
          <div>
            <label htmlFor="tx-note" className={labelClass}>{t('form.noteLabel')}</label>
            <textarea
              ref={noteRef}
              id="tx-note"
              rows={3}
              /* Mirrors the backend note max_length. */
              maxLength={2000}
              value={form.note}
              onChange={(e) => form.setNote(e.target.value)}
              className={inputClass}
            />
          </div>

          {/* Tags: type to pick or create (creation is writer-only - the
              input itself still offers picks to viewers). */}
          <div>
            <label className={labelClass}>{t('form.tagsLabel')}</label>
            <TagInput
              value={form.pendingTags}
              onChange={form.setPendingTags}
              aria-label={t('form.tagsLabel')}
            />
          </div>

          {/* Save as favorite: the record's current values (type,
              description, account, category, note) become a personal
              quick fill. The prompt itself is the host's - this button
              only asks for it. Expense/income records only. */}
          {!adjustmentOn && onSaveFavorite && (
            <button type="button" onClick={onSaveFavorite} className={secondaryButtonClass}>
              {t('favorites.saveAsFavorite')}
            </button>
          )}

          {/* Other-currency facet: fields verbatim from the modal, same gates
              (hidden for adjustments, hidden with no alternative currency). */}
          {!adjustmentOn && otherCurrencies.length > 0 && (
            <div>
              <label className="inline-flex items-center gap-2 text-xs text-text-muted cursor-pointer">
                <input type="checkbox" checked={form.otherCurrency} onChange={(e) => form.setOtherCurrency(e.target.checked)} />
                {t('form.otherCurrency')}
              </label>
              {form.otherCurrency && (
                <>
                  <div className="mt-2 grid grid-cols-2 gap-3">
                    <input
                      id="tx-original-amount"
                      type="text"
                      inputMode="decimal"
                      value={form.originalAmount}
                      onChange={(e) => form.setOriginalAmount(e.target.value)}
                      onBlur={() => markTouched('originalAmount')}
                      placeholder={t('form.originalAmountPlaceholder')}
                      className={`${inputClass} ${errorInput('originalAmount')}`}
                    />
                    <CurrencyPicker
                      mode="single"
                      value={form.originalCurrencyCode}
                      onChange={form.handleOriginalCurrencyChange}
                      currencies={otherCurrencies}
                      primaryCode={form.currencies[0]?.code}
                      placeholder={t('form.currencyPlaceholder')}
                      aria-label={t('form.originalCurrencyAria')}
                      className="w-full"
                    />
                    <div className="col-span-2">
                      <label className={labelClass}>{t('form.adjustmentAccountLabel')}</label>
                      <Select
                        value={form.originalAccountId ?? NO_ADJUSTMENT}
                        onChange={form.handleAdjustmentAccountChange}
                        options={form.adjustmentAccountOptions}
                        placeholder={t('form.selectAccount')}
                        aria-label={t('form.adjustmentAccountAria')}
                        className="w-full"
                      />
                    </div>
                  </div>
                  {/* Below the grid, not inside it: a grid cell here would
                      push the account block down a whole row when the error
                      appears. */}
                  {originalAmountError}
                </>
              )}
            </div>
          )}

          {/* Balance adjustment switch row (label-wrapped switch, text-xs
              label). While ON, the segmented control above is disabled -
              this row carries the state. */}
          {!hideAdjustment && (
            <label className={`inline-flex items-center gap-3 cursor-pointer ${controlHeightClass}`}>
              <Switch
                checked={adjustmentOn}
                onChange={handleAdjustmentToggle}
                aria-label={t('form.balanceAdjustment')}
              />
              <span className="text-xs text-text">{t('form.balanceAdjustment')}</span>
            </label>
          )}
        </div>
      </Disclosure>

      {/* The add-currency sheet mounts after every other overlay this
          component's hosts render around it: at the shared z-modal level
          the later mount stacks above and closes first on Escape. The
          returned code selects the currency field; the enable already ran
          inside the sheet. */}
      {addCurrencyOpen && (
        <AddCurrenciesSheet
          mode="single"
          onPicked={form.setCurrencyCode}
          onClose={() => setAddCurrencyOpen(false)}
        />
      )}
    </>
  )
}
