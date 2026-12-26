import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { AlertCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import Switch from '../common/Switch'
import IconColorPicker from '../common/IconColorPicker'
import InfoHint from '../common/InfoHint'
import CurrencyPicker from '../currencies/CurrencyPicker'
import AddCurrenciesSheet from '../currencies/AddCurrenciesSheet'
import { useAccountForm } from '../../hooks/useAccountForm'
import { usePermissions } from '../../hooks/usePermissions'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { ACCOUNT_KIND_LIST } from './accountKinds'
import { controlHeightClass, inputClass, labelClass } from '../common/formStyles'

const errorInputClass = `${inputClass} bg-negative-bg border-negative ring-1 ring-negative`

function FieldError({ message }: { message: string }) {
  return (
    <div role="alert" className="mt-1 flex items-center gap-1 text-[11px] text-negative font-medium">
      <AlertCircle size={12} className="shrink-0" aria-hidden="true" />
      <span>{message}</span>
    </div>
  )
}

interface Props {
  /** The account form hook's full return value. Host-agnostic: the host
   *  calls useAccountForm and passes the result down - this component
   *  renders the form element and its fields, owns no form state, and
   *  never imports Modal or DetailPanel. The host keys it on
   *  form.sessionKey, so a new session remounts the fields. */
  form: ReturnType<typeof useAccountForm>
  /** The host's form id: the footer's submit button associates with the
   *  form through it, because the footer slot renders outside the form
   *  element that wraps the fields. */
  formId: string
  /** Called on submit (Enter in any text field). The host runs the
   *  validation and the save through form.submit(). */
  onSubmit: () => void
}

/** The account form's fields, one layout for every host: the explainer
 *  and name, the kind cards, currency (create only - edit never changes
 *  it), balance today behind the edit-only starting-balance reveal, the
 *  default switch, icon and color, note, and the leave-out-of-totals
 *  switch. The in-form add-currency sheet mounts as a sibling AFTER the
 *  form element, never inside it: the sheet is a fixed overlay rendered
 *  in place (no portal), so sitting inside the form would make Enter in
 *  its inputs implicitly submit the account form. */
export default function AccountFormFields({ form, formId, onSubmit }: Props) {
  const { t } = useTranslation('accounts')
  const { canManageCurrencies } = usePermissions()
  // No autofocus on touch - don't yank the keyboard up over a fresh form.
  const isTouch = useIsTouch()
  // Label/input wiring ids: a second host could mount beside the first
  // one day, so the pairs never share static ids.
  const idBase = useId()
  const nameId = `${idBase}-name`
  const kindLabelId = `${idBase}-kind-label`
  const currencyId = `${idBase}-currency`
  const openingId = `${idBase}-opening`
  const noteId = `${idBase}-note`

  // A refused submit moves focus to the first field in error, which also
  // scrolls it into view. Focus only - the messages render from form.errors.
  const { errors, failedSubmits } = form
  const firstErrorId = errors.name ? nameId : errors.currency ? currencyId : errors.openingBalance ? openingId : null
  const handledSubmits = useRef(failedSubmits)
  useEffect(() => {
    if (handledSubmits.current === failedSubmits) return
    handledSubmits.current = failedSubmits
    if (firstErrorId !== null) document.getElementById(firstErrorId)?.focus()
  }, [failedSubmits, firstErrorId])

  // The in-form add-currency flow: the picker's action row opens the
  // single-mode sheet; the pick lands back in the currency field.
  const [addCurrencyOpen, setAddCurrencyOpen] = useState(false)

  // Keyboard roving over the kind cards, mirroring SegmentedControl: the
  // arrows move both selection and focus, Home/End jump to the ends.
  const kindRefs = useRef<(HTMLButtonElement | null)[]>([])
  function selectAndFocusKind(index: number) {
    form.setType(ACCOUNT_KIND_LIST[index].value)
    kindRefs.current[index]?.focus()
  }

  function handleKindKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const count = ACCOUNT_KIND_LIST.length
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        e.preventDefault()
        selectAndFocusKind((index + 1) % count)
        break
      case 'ArrowLeft':
      case 'ArrowUp':
        e.preventDefault()
        selectAndFocusKind(((index - 1) % count + count) % count)
        break
      case 'Home':
        e.preventDefault()
        selectAndFocusKind(0)
        break
      case 'End':
        e.preventDefault()
        selectAndFocusKind(count - 1)
        break
      case 'Enter':
      case ' ':
        e.preventDefault()
        form.setType(ACCOUNT_KIND_LIST[index].value)
        break
      default:
        break
    }
  }

  return (
    <>
      <form id={formId} onSubmit={(e) => { e.preventDefault(); onSubmit() }} className="space-y-4">
        {!form.isEdit && (
          <p className="text-sm text-text-muted">{t('explainer')}</p>
        )}

        <div>
          <label htmlFor={nameId} className={labelClass}>{t('fields.name')} <span className="text-negative">*</span></label>
          <input id={nameId} value={form.name} onChange={(e) => form.setName(e.target.value)} className={errors.name ? errorInputClass : inputClass} aria-invalid={errors.name !== undefined} autoFocus={!isTouch} />
          {errors.name && <FieldError message={errors.name} />}
        </div>

        <div>
          <span id={kindLabelId} className={labelClass}>{t('fields.kind')}</span>
          <div role="radiogroup" aria-labelledby={kindLabelId} className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {ACCOUNT_KIND_LIST.map((kind, i) => {
              const selected = kind.value === form.type
              // Member lookup, not a kindIcon() call: the compiler lint
              // reads a resolver call into a capitalized const as a
              // component created during render.
              const Icon = kind.icon
              return (
                <button
                  key={kind.value}
                  ref={(el) => { kindRefs.current[i] = el }}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => form.setType(kind.value)}
                  onKeyDown={(e) => handleKindKeyDown(e, i)}
                  className={
                    `flex flex-col items-start gap-1 rounded-sm border p-2 text-left text-xs text-text transition-colors ${controlHeightClass} ` +
                    (selected
                      ? 'border-primary bg-primary text-white'
                      : 'border-border bg-surface hover:bg-surface-hover')
                  }
                >
                  <span className="flex items-center gap-1.5 font-medium">
                    <Icon size={14} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
                    {t(kind.labelKey)}
                  </span>
                  <span className={selected ? 'text-[11px] opacity-80' : 'text-[11px] text-text-muted'}>
                    {t(kind.hintKey)}
                  </span>
                </button>
              )
            })}
          </div>
          <p className="mt-1 text-[11px] text-text-muted">{t('kinds.iconOnlyNote')}</p>
        </div>

        {!form.isEdit && form.shownCurrencies.length === 1 && (
          <div>
            <span className={labelClass}>{t('fields.currency')}</span>
            <p className="font-mono text-xs text-text">{form.effectiveCurrency}</p>
          </div>
        )}

        {!form.isEdit && form.shownCurrencies.length !== 1 && (
          <div>
            <label htmlFor={currencyId} className={labelClass}>{t('fields.currency')} <span className="text-negative">*</span></label>
            <CurrencyPicker
              id={currencyId}
              error={errors.currency}
              mode="single"
              value={form.currencyCode}
              onChange={form.setCurrencyCode}
              currencies={form.shownCurrencies}
              placeholder={t('fields.currencyPlaceholder')}
              aria-label={t('fields.currencyAria')}
              onAdd={canManageCurrencies ? () => setAddCurrencyOpen(true) : undefined}
              className="w-full"
            />
          </div>
        )}

        {form.isEdit && !form.showOpeningBalance ? (
          <button
            type="button"
            onClick={() => form.setShowOpeningBalance(true)}
            className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text transition-colors touch-hit rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
          >
            {t('fields.changeStartingBalance')}
          </button>
        ) : (
          <div>
            <div className="flex items-center gap-1">
              <label htmlFor={openingId} className={labelClass}>{t('fields.balanceToday')}</label>
              {!form.isEdit && (
                <InfoHint
                  ariaLabel={t('fields.hintAria', { field: t('fields.balanceToday') })}
                  text={t('fields.balanceTodayHint')}
                />
              )}
            </div>
            {form.isEdit && (
              <p className="mb-1 text-xs text-warning-text">{t('fields.startingBalanceWarning')}</p>
            )}
            {/* text (not number): comma-decimal entry must reach the
                submit-time parser as typed (normalizeAmountInput). */}
            <input
              id={openingId}
              type="text" inputMode="decimal"
              value={form.openingBalance}
              onChange={(e) => form.setOpeningBalance(e.target.value)}
              className={errors.openingBalance ? errorInputClass : inputClass}
              aria-invalid={errors.openingBalance !== undefined}
            />
            {errors.openingBalance && <FieldError message={errors.openingBalance} />}
          </div>
        )}

        {form.defaultCode !== null && form.canChooseDefault && (
          <div className="flex items-center gap-2">
            <label className={`inline-flex items-center gap-3 text-xs text-text cursor-pointer ${controlHeightClass}`}>
              <Switch
                checked={form.isDefault}
                onChange={form.setIsDefault}
                aria-label={t('fields.useFirstFor', { code: form.defaultCode })}
              />
              {t('fields.useFirstFor', { code: form.defaultCode })}
            </label>
            <InfoHint
              ariaLabel={t('fields.hintAria', { field: t('fields.useFirstFor', { code: form.defaultCode }) })}
              text={t('fields.defaultHint')}
            />
          </div>
        )}

        {form.defaultCode !== null && form.isFirstInCurrency && (
          <p className="text-xs text-text-muted">{t('fields.willBeDefault', { code: form.defaultCode })}</p>
        )}

        {form.defaultCode !== null && form.isCurrentDefault && (
          <p className="text-xs text-text-muted">{t('fields.isDefault', { code: form.defaultCode })}</p>
        )}

        <IconColorPicker
          icon={form.icon}
          color={form.color}
          name={form.name}
          onChange={form.setIconColor}
        />

        {/* maxLength mirrors the backend's 2000-char cap on the note. */}
        <div>
          <label htmlFor={noteId} className={labelClass}>{t('fields.note')}</label>
          <textarea
            id={noteId}
            value={form.note}
            onChange={(e) => form.setNote(e.target.value)}
            maxLength={2000}
            rows={3}
            className={inputClass}
          />
        </div>

        <div>
          <label className="inline-flex items-center gap-3 text-xs text-text cursor-pointer">
            <Switch
              checked={form.excludeFromTotals}
              onChange={form.setExcludeFromTotals}
              aria-label={t('fields.excludeFromTotals')}
            />
            {t('fields.excludeFromTotals')}
          </label>
          <p className="mt-1 text-xs text-text-muted">{t('fields.excludeFromTotalsHint')}</p>
        </div>
      </form>
      {/* Mounts AFTER the form element: the sheet is the topmost overlay by
          mount order, and staying outside the form keeps Enter in its
          inputs from implicitly submitting the account form. The form stays
          mounted underneath - chain-closing it would destroy the typed
          values. The returned code selects the currency field; the enable
          already ran inside the sheet. */}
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
