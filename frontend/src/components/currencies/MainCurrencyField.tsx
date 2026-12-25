import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import CurrencyPicker from './CurrencyPicker'
import { currencyName, type CurrencyRef } from '../../utils/currencyNames'
import { suggestedCurrencies } from '../../utils/regionCurrency'
import { getLanguage } from '../../utils/format'
import { controlHeightClass, labelClass } from '../common/formStyles'
import type { MainCurrencyFieldValue } from '../../hooks/useMainCurrency'

/** How many suggestion choices the field renders. */
const MAX_CHOICES = 5

interface MainCurrencyFieldProps {
  /** The current answer: the main code plus the tapped extras, in tap
   *  order. Hosts hold it via useMainCurrency and serialize
   *  [main, ...extras] on submit. */
  value: MainCurrencyFieldValue
  onChange: (value: MainCurrencyFieldValue) => void
  /** The options source, prop-fed because every host flow runs before an
   *  authenticated enabled-currencies query exists (the register form has
   *  no workspace at all): the public catalog signed out, the global
   *  catalog signed in. Rows may carry `is_custom`; a custom currency
   *  belongs to an existing workspace and must stay out of a new one, so
   *  the field drops them itself - call sites cannot forget the filter. */
  currencies: Array<CurrencyRef & { is_custom?: boolean }>
}

/**
 * The one main-currency field: up to five large radio choices (code, name
 * in the UI language, symbol) with the likeliest checked, "I also use"
 * toggle chips for the remaining suggestions, and an "Other currency..."
 * picker that reaches the whole catalog through search. The main choice is
 * exclusive and always present (the host's seeded value guarantees the
 * payload never goes out without one); the extras ride along in tap order.
 * The search picker is an immediate-action control: its value stays null,
 * because a pick becomes the checked radio choice above, so the trigger
 * itself keeps no selection state and always reads as the affordance.
 */
export default function MainCurrencyField({ value, onChange, currencies }: MainCurrencyFieldProps) {
  const { t } = useTranslation('common')
  // Radio inputs group by name; a useId keeps concurrent instances on one
  // page from cross-talking (today no page hosts two, but the field cannot
  // know that).
  const groupName = useId()
  const options = currencies.filter((c) => !c.is_custom)
  const byCode = new Map(options.map((c) => [c.code, c]))
  const lang = getLanguage()

  // Choice rows: the region+language suggestions this list holds, then the
  // current main when it came from the search picker and is not among
  // them - its checked row has to exist somewhere. A main the list does
  // not hold (request still in flight or failed) still renders from the
  // shared locale namer, which names real ISO codes without the catalog.
  const suggestionCodes = suggestedCurrencies(lang, MAX_CHOICES).filter((code) => byCode.has(code))
  const choiceCodes = [...suggestionCodes]
  if (value.main !== '' && !choiceCodes.includes(value.main)) choiceCodes.push(value.main)
  // Extras chips cover the other suggestions only; a picked-other main is
  // radio-only, and the main itself never offers a chip beside its radio.
  const extrasCodes = suggestionCodes.filter((code) => code !== value.main)

  const setMain = (main: string) => {
    // The main cannot also ride as an extra - the payload must stay a set.
    onChange({ main, extras: value.extras.filter((code) => code !== main) })
  }
  const toggleExtra = (code: string) => {
    onChange(
      value.extras.includes(code)
        ? { ...value, extras: value.extras.filter((c) => c !== code) }
        : { ...value, extras: [...value.extras, code] },
    )
  }

  return (
    <fieldset>
      {/* The shared label treatment; px-0 neutralizes the browser's default
          legend inset so the heading aligns with plain field labels. */}
      <legend className={`${labelClass} px-0`}>
        {t('mainCurrency.question')}
      </legend>
      {/* Rows and the blocks around them sit tighter below 640px, where tall
          hosts like the register's second step must fit a phone screen; the
          desktop rhythm is unchanged. */}
      <div className="space-y-1.5 max-sm:space-y-1">
        {choiceCodes.map((code) => {
          const row = byCode.get(code)
          const checked = value.main === code
          return (
            <label
              key={code}
              className={`flex items-center gap-3 px-3 border border-border rounded-sm cursor-pointer hover:bg-surface-hover transition-colors ${
                checked ? 'bg-surface-muted' : ''
              } ${controlHeightClass}`}
            >
              <input
                type="radio"
                name={groupName}
                value={code}
                checked={checked}
                onChange={() => setMain(code)}
              />
              <span className={`font-mono text-sm text-text ${checked ? 'font-medium' : ''}`}>{code}</span>
              <span className="flex-1 truncate text-sm text-text-muted">
                {currencyName(code, row?.name ?? code)}
              </span>
              {row !== undefined && (
                <span className="font-mono text-xs text-text-muted">{row.symbol}</span>
              )}
            </label>
          )
        })}
      </div>
      {extrasCodes.length > 0 && (
        <div className="mt-3 max-sm:mt-2">
          <p className={labelClass}>
            {t('mainCurrency.alsoUse')}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {extrasCodes.map((code) => {
              const on = value.extras.includes(code)
              return (
                <button
                  key={code}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleExtra(code)}
                  className={`${controlHeightClass} px-2.5 rounded-sm border font-mono text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ${
                    on
                      ? 'bg-primary text-white border-primary'
                      : 'bg-surface text-text-muted border-border hover:bg-surface-hover hover:text-text'
                  }`}
                >
                  {code}
                </button>
              )
            })}
          </div>
        </div>
      )}
      <div className="mt-2 max-sm:mt-1.5">
        <CurrencyPicker
          mode="single"
          value={null}
          onChange={setMain}
          currencies={options}
          placeholder={t('mainCurrency.other')}
          aria-label={t('mainCurrency.other')}
          className="w-full"
        />
      </div>
      <p className="mt-1 text-[11px] text-text-muted">{t('mainCurrency.hint')}</p>
    </fieldset>
  )
}
