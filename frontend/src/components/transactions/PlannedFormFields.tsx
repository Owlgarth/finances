import { useEffect, useRef, useState, type FocusEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle } from 'lucide-react'
import SegmentedControl from '../common/SegmentedControl'
import Select from '../common/Select'
import DatePicker from '../DatePicker'
import AmountField from './AmountField'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { usePlannedFieldOptions, usePlannedForm } from '../../hooks/usePlannedForm'
import { useButtonBlurGuard } from '../../hooks/useButtonBlurGuard'
import { NO_ACCOUNT } from '../../utils/accountSelect'
import { inputClass, labelClass } from '../common/formStyles'
import CategoryPicker from '../categories/CategoryPicker'
import TransferSideFields from './TransferSideFields'

interface Props {
  /** The planned form hook's full return value. Host-agnostic: the host
      calls usePlannedForm and passes the result down - this component
      renders fields, owns no form state, and never imports Modal. The host
      keys it on form.sessionKey: the remount is the reset for the local
      error latches and re-fires the name input's per-session autoFocus. */
  form: ReturnType<typeof usePlannedForm>
}

/** Validatable fields in visual order (name, amount, then the amount's
 *  trailing currency button) - after a submit attempt the first invalid
 *  field in THIS order receives focus. */
const FIELD_ORDER = ['name', 'amount', 'currencyCode'] as const
type FieldKey = (typeof FIELD_ORDER)[number]

/** DOM ids for focus-first-invalid: natives and Select triggers alike -
 *  Select forwards no ref, but its id prop lands on the trigger button.
 *  The currency id is AmountField's `${id}-currency` derivation. */
const FIELD_IDS: Record<FieldKey, string> = {
  name: 'planned-name',
  amount: 'planned-amount',
  currencyCode: 'planned-amount-currency',
}

/** The planned create form's fields, one layout for every host: name,
 *  amount with its trailing currency button, date, then account and
 *  category side by side. Name and Amount are required and carry the
 *  required marker. Self-translating. */
export default function PlannedFormFields({ form }: Props) {
  const { t } = useTranslation('planned')
  // The type labels live in the transactions namespace - the same keys the
  // transaction form's Expense/Income control uses (one label per concept,
  // no planned-namespace duplicate). Hoisted per the aliased-t rule.
  const { t: tTx } = useTranslation('transactions')
  const typeLabel = tTx('form.typeLabel')
  const typeAria = tTx('form.typeAria')
  const expenseLabel = tTx('type.expense')
  const incomeLabel = tTx('type.income')
  const transferLabel = tTx('type.transfer')
  const isTouch = useIsTouch()
  // The form's currency floats its default-flagged account to the top of
  // the account list (the shared hook's ordering).
  const { accountOptions, currencies } = usePlannedFieldOptions(form.stored, form.currencyCode ?? undefined)

  // Inline-error display gate: an error shows after its field's first
  // invalid USER blur, then tracks every keystroke because form.errors
  // re-derives every render; any submit attempt shows every error. The
  // currency is a Select-only field - it has no blur, so only a submit
  // attempt shows it. Three blurs are not that first user blur:
  // - one a form button caused: pressing Add or Cancel is the button's
  //   own action, and an error row raised by it would move the button
  //   between the press and the release;
  // - one that lands while the document has lost focus: a window or
  //   browser-chrome switch blurs the field without the user doing
  //   anything here (hasFocus is false exactly while focus sits outside
  //   the document);
  // - one the page's own focus moves fire before any user input: the
  //   name field's mount autofocus is stolen again by the host's focus
  //   restore right after mount, and latching that programmatic blur
  //   would greet a fresh open with "Name is required".
  const isButtonBlur = useButtonBlurGuard()
  const [touched, setTouched] = useState({ name: false, amount: false })
  // The user-input arm for the last case: focusing or leaving a field
  // always takes a pointer or key event, so every blur that can follow
  // one is a user blur, while the mount-time steals precede any input.
  // One-way ref, no re-render; the sessionKey remount re-arms it per
  // session.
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
  const markTouched = (key: 'name' | 'amount', e: FocusEvent<HTMLElement>) => {
    if (!document.hasFocus()) return
    if (!userInteractedRef.current) return
    if (isButtonBlur(e)) return
    setTouched((prev) => ({ ...prev, [key]: true }))
  }
  const showAll = form.submitCount > 0
  const nameError = touched.name || showAll ? form.errors.name : undefined
  const amountError = touched.amount || showAll ? form.errors.amount : undefined
  const currencyError = showAll ? form.errors.currencyCode : undefined
  const nameInput = `${inputClass} ${nameError ? 'bg-negative-bg border-negative ring-1 ring-negative ' : ''}`

  // Focus the first invalid field after a submit attempt: focus-only effect
  // keyed on the submit counter. Errors are read as of the post-submit
  // render; re-running on their identity would refocus on every keystroke.
  useEffect(() => {
    if (form.submitCount === 0) return
    const firstInvalid = FIELD_ORDER.find((key) => !!form.errors[key])
    if (firstInvalid) document.getElementById(FIELD_IDS[firstInvalid])?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.submitCount])

  return (
    <div className="space-y-4">
      {/* Type: Expense / Income / Transfer first, as on the transaction form.
          Income uses the positive tone. */}
      <div>
        <label className={labelClass}>{typeLabel}</label>
        <SegmentedControl
          value={form.type}
          onChange={form.setType}
          aria-label={typeAria}
          options={[
            { value: 'expense', label: expenseLabel },
            { value: 'income', label: incomeLabel, tone: 'positive' },
            { value: 'transfer', label: transferLabel },
          ]}
        />
      </div>

      {/* No autofocus on touch - never yank the keyboard up over a fresh form. */}
      <div>
        <label htmlFor="planned-name" className={labelClass}>{t('form.nameLabel')} <span className="text-negative">*</span></label>
        <input
          id="planned-name"
          value={form.name}
          onChange={(e) => form.setName(e.target.value)}
          onBlur={(e) => markTouched('name', e)}
          autoFocus={!isTouch}
          className={nameInput}
        />
        {nameError && (
          <div role="alert" className="mt-1 flex items-center gap-1 text-[11px] text-negative font-medium">
            <AlertCircle size={12} className="shrink-0" />
            <span>{nameError}</span>
          </div>
        )}
      </div>

      {/* Amount with the trailing currency code button; locked to the
          account's currency while an account is set. One shown currency
          and no account: the code as text, nothing to pick at. */}
      <AmountField
        id="planned-amount"
        label={t('form.amountLabel')}
        required
        value={form.amount}
        onChange={form.setAmount}
        currency={{
          label: t('form.currencyLabel'),
          code: form.currencyCode,
          currencies,
          onChange: form.setCurrencyCode,
          placeholder: t('form.selectCurrency'),
          locked: form.accountId !== null,
          staticCode: currencies.length === 1 && form.accountId === null,
          ariaLabel: t('form.currencyAria'),
          error: currencyError,
        }}
        error={amountError}
        onBlur={(e) => markTouched('amount', e)}
      />

      <div>
        <label htmlFor="planned-date" className={labelClass}>{t('form.dateLabel')}</label>
        <DatePicker id="planned-date" value={form.plannedDate} onChange={form.setPlannedDate} />
      </div>

      {/* Account | Category, both optional. No cross-axis alignment on the
          pair: an end-aligned control drops below its sibling as soon as
          the sibling shows its error line. A transfer has two sides and no
          category instead. */}
      {form.type === 'transfer' ? (
        <TransferSideFields
          fromId={form.accountId}
          onFromChange={form.handleAccountChange}
          side={form.side}
          onSideChange={form.setSide}
          missing={showAll ? (form.errors.side ?? null) : null}
        />
      ) : (
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="planned-account" className={labelClass}>{t('form.accountLabel')}</label>
          <Select
            id="planned-account"
            value={form.accountId ?? NO_ACCOUNT}
            onChange={form.handleAccountChange}
            options={accountOptions}
            placeholder={t('form.selectAccount')}
            aria-label={t('form.accountAria')}
            className="w-full"
          />
        </div>
        <div>
          <label htmlFor="planned-category" className={labelClass}>{t('form.categoryLabel')}</label>
          <CategoryPicker
            id="planned-category"
            value={form.categoryId}
            onChange={form.setCategoryId}
            storedCategory={form.stored.category}
            className="w-full"
          />
        </div>
      </div>
      )}
    </div>
  )
}
