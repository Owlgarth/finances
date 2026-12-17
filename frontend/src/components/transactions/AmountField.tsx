import type { FocusEvent, ReactNode, RefObject } from 'react'
import { AlertCircle } from 'lucide-react'
import CurrencyPicker from '../currencies/CurrencyPicker'
import type { CurrencyRef } from '../../utils/currencyNames'
import { inputClass, labelClass } from '../common/formStyles'

/** Trailing currency code button + its picker panel. Every translated
 *  string arrives here already resolved - the component owns layout. */
export interface AmountFieldCurrency {
  /** Visible label above the code button (already translated). */
  label: string
  code: string | null
  /** The pickable currency rows (the enabled list); the picker names,
   *  groups and searches them itself. */
  currencies: CurrencyRef[]
  onChange: (code: string) => void
  /** Muted placeholder while no code is selected (already translated). */
  placeholder: string
  /** Ids of elements that describe the code button's trigger. */
  'aria-describedby'?: string
  /** Locked to the account's currency: the button renders disabled but
   *  still shows the code. */
  locked: boolean
  /** Renders the code as plain text instead of the picker: with exactly
   *  one shown currency there is nothing to pick at (the one-currency
   *  form), so the row reads the code without a control. */
  staticCode?: boolean
  ariaLabel: string
  /** Error line under the button (the same idiom as the amount's). */
  error?: string
}

interface Props {
  /** Label above the input (already translated by the caller). */
  label: string
  /** Marks the field as required: a `*` in the negative color after the
   *  label text. Display only - the form's own validation stays the gate. */
  required?: boolean
  value: string
  onChange: (value: string) => void
  /** Sign prefix that follows the record type ('-' expense, '+' income,
   *  '' transfer). Rendered at the input's left edge, decorative and
   *  aria-hidden (the type control carries the state; no prefix for
   *  adjustments - the delta carries its own sign). */
  signPrefix?: string
  /** Trailing currency code button + its picker panel. Omit the whole
   *  group for the transfer flavor - the currency comes from the From
   *  account, so there is nothing to pick. */
  currency?: AmountFieldCurrency
  /** Error line under the input (the EditableField idiom); omit = valid. */
  error?: string
  id: string
  inputRef?: RefObject<HTMLInputElement | null>
  autoFocus?: boolean
  /** Blur signal for the caller's error-display gate (an error shows
   *  after the field's first invalid blur, then tracks keystrokes). The
   *  event is forwarded so the caller can consult the button-blur guard. */
  onBlur?: (e: FocusEvent<HTMLInputElement>) => void
  /** Ids of elements that describe the input, read after its label. */
  'aria-describedby'?: string
  /** Optional hint row under the input, inside the amount column
   *  (e.g. the suggestion Last-amount button). Rendered as-is - the
   *  caller owns content, translation, and any styling. */
  hint?: ReactNode
}

/** The amount row shared by every record type: label, optional sign
 *  prefix, text amount input (comma-decimal typing must reach the
 *  submit-time parser), and the trailing currency code button. One-width-
 *  class rule: the row owns layout (flex), the amount column owns
 *  flex-1 min-w-0, the input's w-full (inside inputClass) is its only
 *  width utility, the Select gets exactly one width class. Presentational
 *  - all state and validation live with the caller. */
export default function AmountField({
  label,
  required,
  value,
  onChange,
  signPrefix,
  currency,
  error,
  id,
  inputRef,
  autoFocus,
  onBlur,
  'aria-describedby': ariaDescribedBy,
  hint,
}: Props) {
  return (
    <div>
      <div className="flex items-end gap-2">
        <div className="flex-1 min-w-0">
          <label htmlFor={id} className={labelClass}>
            {label} {required && <span className="text-negative">*</span>}
          </label>
          <div className="relative">
            {signPrefix && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 font-mono text-xs text-text-muted"
              >
                {signPrefix}
              </span>
            )}
            {/* text (not number): comma-decimal typing must arrive as text and
                parse at submit (normalizeAmountInput, hook-side). */}
            <input
              id={id}
              ref={inputRef}
              type="text"
              inputMode="decimal"
              value={value}
              onChange={(e) => onChange(e.target.value)}
              onBlur={onBlur}
              autoFocus={autoFocus}
              aria-describedby={ariaDescribedBy}
              className={`${inputClass} ${signPrefix ? 'pl-6 ' : ''}${error ? 'bg-negative-bg border-negative ring-1 ring-negative ' : ''}`}
            />
          </div>
          {hint}
        </div>
        {currency && (
          <div className="w-24 shrink-0">
            <label htmlFor={currency.staticCode ? undefined : `${id}-currency`} className={labelClass}>{currency.label}</label>
            {/* The compact code button is the shared currency picker (one
                pinned width). Locked while an account is set: disabled, still
                showing the code. Static in a one-shown-currency form: the
                code as plain text, no control. aria-label gives the
                accessible name beyond the visible code. */}
            {currency.staticCode ? (
              <p className="py-1.5 text-sm font-mono text-text">{currency.code ?? ''}</p>
            ) : (
              <CurrencyPicker
                id={`${id}-currency`}
                mode="single"
                value={currency.code}
                onChange={currency.onChange}
                currencies={currency.currencies}
                placeholder={currency.placeholder}
                aria-label={currency.ariaLabel}
                aria-describedby={currency['aria-describedby']}
                disabled={currency.locked}
                error={currency.error}
                className="w-full"
              />
            )}
          </div>
        )}
      </div>
      {/* The error row lives OUTSIDE the items-end row: reserving space
          inside the amount column would sink the currency column's bottom
          alignment below the input. The slot reserves the error row's
          height even while empty, so an error appearing after a blur or a
          failed submit never moves the controls below it - a row inserted
          between a button's press and its release lands the release off
          the button and eats the click. Only error-capable callers
          reserve the space (they pass an onBlur for the display gate, or
          an error); display-only editors render no slot. One line of 11px
          text at the app's 1.5 leading fills the slot. Row and slot share
          one wrapper element: as fragment children they became direct
          siblings in the caller's spaced container, whose sibling gap
          outweighed the slot's own margin and rendered the error low. */}
      {(onBlur !== undefined || error !== undefined) && (
        <div className="mt-1 min-h-[17px]">
          {error && (
            <div role="alert" className="flex items-center gap-1 text-[11px] text-negative font-medium">
              <AlertCircle size={12} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
