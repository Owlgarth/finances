import { SUGGESTED_BY_LANGUAGE, type CurrencyRef } from './currencyNames'
import { getLanguage } from './format'

/** Region-to-currency map for the suggestion order: the region a browser
 *  locale implies leads the suggestion list with its own currency, ahead
 *  of the interface language's defaults. Covers the eurozone (plus the
 *  microstates and de-facto users of the euro), the regions of the three
 *  interface languages, and other common ones. A region missing here just
 *  falls through to the language defaults - the picker still reaches every
 *  catalog code through search, so the map only tunes the lead order. */
const REGION_CURRENCY: Record<string, string> = {
  // Eurozone members and the territories using the euro.
  AT: 'EUR', BE: 'EUR', HR: 'EUR', CY: 'EUR', EE: 'EUR', FI: 'EUR', FR: 'EUR',
  DE: 'EUR', GR: 'EUR', IE: 'EUR', IT: 'EUR', LV: 'EUR', LT: 'EUR', LU: 'EUR',
  MT: 'EUR', NL: 'EUR', PT: 'EUR', SK: 'EUR', SI: 'EUR', ES: 'EUR',
  AD: 'EUR', MC: 'EUR', SM: 'EUR', VA: 'EUR', ME: 'EUR', XK: 'EUR',
  // Interface-language regions.
  PL: 'PLN', UA: 'UAH',
  // English-speaking regions beyond IE above.
  US: 'USD', GB: 'GBP', AU: 'AUD', CA: 'CAD', NZ: 'NZD', IN: 'INR',
  // Other common ones.
  CH: 'CHF', CZ: 'CZK', SE: 'SEK', NO: 'NOK', DK: 'DKK', JP: 'JPY', CN: 'CNY',
  TR: 'TRY', BR: 'BRL', MX: 'MXN', RU: 'RUB', RO: 'RON', HU: 'HUF', BG: 'BGN',
  IL: 'ILS', SA: 'SAR', AE: 'AED', ZA: 'ZAR', KR: 'KRW', SG: 'SGD', HK: 'HKD',
  TH: 'THB', ID: 'IDR',
}

/** The region implied by the browser's locale list, or null when no locale
 *  carries one (or the runtime cannot resolve it). Walks navigator.languages
 *  (falling back to navigator.language) and returns the first resolvable
 *  region, so a browser set to pl-PL yields PL regardless of the interface
 *  language chosen in the app. Malformed tags and runtimes without a working
 *  Intl.Locale are skipped, never thrown. */
export function regionFromLocale(): string | null {
  const candidates =
    typeof navigator === 'undefined'
      ? []
      : [...(navigator.languages ?? []), navigator.language]
  for (const tag of candidates) {
    if (!tag) continue
    try {
      const region = new Intl.Locale(tag).maximize().region
      if (region) return region
    } catch {
      // Malformed tag or a rejecting runtime: try the next candidate.
    }
  }
  return null
}

/** Suggested currency codes for an interface language, likeliest first,
 *  capped at `max`: the browser region's currency (when the map knows it),
 *  then the language's defaults (utils/currencyNames.ts), deduplicated.
 *  Codes missing from a caller's list are skipped by the caller, mirroring
 *  the picker's suggested-group contract.
 *
 *  Worked examples (docblock examples are the contract - no test file
 *  pins these examples, so they are the review reference;
 *  region-dependent ones name the browser locale they assume):
 *    pl-PL browser, lang 'pl': suggestedCurrencies('pl', 5)
 *      === ['PLN', 'EUR', 'USD']  (the region currency leads; the language
 *      defaults follow without duplicates)
 *    en-GB browser, lang 'en': suggestedCurrencies('en', 5)
 *      === ['GBP', 'EUR', 'USD']
 *    pl-PL browser, lang 'de' (no language defaults of its own; the
 *      English defaults stand in): suggestedCurrencies('de', 5)
 *      === ['PLN', 'EUR', 'USD', 'GBP']  (the region currency leads; the
 *      English defaults follow without duplicates)
 *    slice cap: suggestedCurrencies('uk', 3) has at most 3 entries
 */
export function suggestedCurrencies(lang: string, max: number): string[] {
  const region = regionFromLocale()
  const regionCurrency = region !== null ? REGION_CURRENCY[region] : undefined
  const languageDefaults = SUGGESTED_BY_LANGUAGE[lang] ?? SUGGESTED_BY_LANGUAGE.en
  const suggestions: string[] = []
  if (regionCurrency !== undefined) suggestions.push(regionCurrency)
  for (const code of languageDefaults) {
    if (!suggestions.includes(code)) suggestions.push(code)
  }
  return suggestions.slice(0, max)
}

/** The likeliest main-currency suggestion that exists in a caller's list:
 *  the first entry of suggestedCurrencies the list actually holds, or null
 *  when the list is empty, still loading, or holds none of them. Callers
 *  seed or upgrade a form's default main currency with it. */
export function likeliestCurrency(
  currencies: CurrencyRef[],
  lang: string = getLanguage(),
): string | null {
  const byCode = new Set(currencies.map((c) => c.code))
  for (const code of suggestedCurrencies(lang, SUGGESTION_CAP)) {
    if (byCode.has(code)) return code
  }
  return null
}

/** How many suggestions are considered: the same cap the main-currency
 *  field renders as choices, kept as one constant so the likeliest pick
 *  and the rendered choices can never disagree about the candidate pool. */
const SUGGESTION_CAP = 5
