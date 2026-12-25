import { currencyDisplayNameIn } from './currencies'
import { getLanguage } from './format'

/** The minimal currency row the picker machinery reads. The wire's
 *  CatalogCurrency, the pre-auth static list, and the settings rows all
 *  satisfy it structurally, so callers pass their own lists unchanged. */
export interface CurrencyRef {
  code: string
  name: string
  symbol: string
}

/** A currency's name in the UI language, for option rows and search. A thin
 *  wrapper over the shared per-language Intl.DisplayNames cache in
 *  utils/currencies.ts - never a second cache: naming a currency is already
 *  keyed per language there, and every picker displays in the UI language.
 *  `fallbackName` is the English catalog name the caller already holds; it
 *  is returned whenever the API cannot name the code (missing or rejecting
 *  API, a custom code unknown to the locale data).
 *
 *  Worked examples (docblock examples are the contract - no test file
 *  pins these examples, so they are the review reference; keep them in
 *  sync if the behavior ever changes):
 *    en (default): currencyName('PLN', 'Polish Zloty') === 'Polish Zloty'
 *    pl:           currencyName('PLN', 'Polish Zloty') === 'złoty polski'
 *    any language, a custom code: currencyName('PTS', 'Points') === 'Points'
 */
export function currencyName(code: string, fallbackName: string): string {
  return currencyDisplayNameIn(code, fallbackName, getLanguage())
}

/** The codes the currency picker groups under "Suggested" for an interface
 *  language, after the caller's main currency. A language the map does not
 *  know falls back to the en defaults. Codes missing from a caller's list
 *  are simply skipped, so pre-workspace sites listing a subset still get
 *  the same lead order; a custom code appears in no list and stays in the
 *  picker's A-Z run. */
export const SUGGESTED_BY_LANGUAGE: Record<string, readonly string[]> = {
  en: ['EUR', 'USD', 'GBP'],
  pl: ['PLN', 'EUR', 'USD'],
  uk: ['UAH', 'EUR', 'USD', 'PLN'],
}

/** Whether a currency matches a search query: a case-insensitive substring
 *  test against the code, the name in the interface language `lang`, the
 *  English catalog name, and the symbol. Diacritics stay as typed on both
 *  sides - no folding - so Polish "Szwajcar" reaches "szwajcarski frank"
 *  but "swzwajcar" reaches nothing. The query is trimmed; an empty (or
 *  whitespace) query matches everything, which the panel never relies on
 *  (it skips filtering while the query is empty).
 *
 *  Worked examples (docblock examples are the contract - no test file
 *  pins these examples, so they are the review reference):
 *    pl: matchesCurrency('Szwajcar', CHF row, 'pl') === true
 *        ("szwajcarski frank" contains "szwajcar")
 *    en: matchesCurrency('swiss', CHF row, 'en') === true
 *        (the English catalog name matches in every language)
 *    any: matchesCurrency('chf', CHF row, 'pl') === true (the code)
 *    pl: matchesCurrency('zł', PLN row, 'pl') === true (the symbol)
 */
export function matchesCurrency(query: string, currency: CurrencyRef, lang: string = getLanguage()): boolean {
  const needle = query.trim().toLowerCase()
  return (
    currency.code.toLowerCase().includes(needle) ||
    currencyDisplayNameIn(currency.code, currency.name, lang).toLowerCase().includes(needle) ||
    currency.name.toLowerCase().includes(needle) ||
    currency.symbol.toLowerCase().includes(needle)
  )
}
