import { getLanguage } from './format'

/** Active currency codes for a budget view: the configured set in stored
 *  order (first = default view), then data-only codes (present in summary
 *  items but not configured) in enabled-currency order, then any remaining
 *  data codes not in the enabled list. The configured set is never empty -
 *  a budget is created with at least one currency and an empty set cannot
 *  be saved - so no fallback code is needed here. */
export function activeCurrencyCodes(
  configured: string[],
  items: { currency_code: string }[],
  enabled: string[],
): string[] {
  const present = new Set(items.map((i) => i.currency_code))
  const dataOnly = enabled.filter((code) => present.has(code) && !configured.includes(code))
  for (const code of present) {
    if (!configured.includes(code) && !dataOnly.includes(code)) dataOnly.push(code)
  }
  return [...configured, ...dataOnly]
}

/** One Intl.DisplayNames per language, created on first use. The
 *  constructor is the expensive half of naming a currency, and option
 *  lists name every workspace currency on each render. Instances are
 *  immutable, so sharing one per language is safe. */
const currencyDisplayNames = new Map<string, Intl.DisplayNames>()

/** The cached currency namer for a language, or undefined when the
 *  browser cannot build one (no Intl.DisplayNames, or a tag it rejects).
 *  Nothing is cached in that case, so a later working call is not
 *  poisoned by an early failure. */
function displayNamesFor(language: string): Intl.DisplayNames | undefined {
  const cached = currencyDisplayNames.get(language)
  if (cached) return cached
  try {
    const created = new Intl.DisplayNames([language], { type: 'currency' })
    currencyDisplayNames.set(language, created)
    return created
  } catch {
    return undefined
  }
}

/** A currency's name in the UI language, for option labels and rows.
 *  `fallbackName` is the English catalog name the caller already holds.
 *  It is returned whenever the API cannot name the code: the API is
 *  missing or rejects the language, the code is not three letters (a
 *  custom currency may be three to eight letters: RangeError), or the
 *  code is well-formed but unknown to the locale data - Intl.DisplayNames
 *  then answers the code itself, which is the three-letter custom
 *  currency case.
 *
 *  Worked examples (docblock examples are the contract - no test file
 *  pins these examples, so they are the review reference; keep them in
 *  sync if the behavior ever changes):
 *    en (default): currencyDisplayName('PLN', 'Polish Zloty') === 'Polish Zloty'
 *    pl:           currencyDisplayName('PLN', 'Polish Zloty') === 'złoty polski'
 *    uk:           currencyDisplayName('PLN', 'Polish Zloty') === 'польський злотий'
 *    any language, an unknown three-letter code (a custom currency):
 *                  currencyDisplayName('PTS', 'Points') === 'Points'
 *    any language, a code longer than three letters (a custom currency):
 *                  currencyDisplayName('POINTS', 'Points') === 'Points'
 */
/** currencyDisplayName with an explicit language tag: the shared namer for
 *  callers that name a currency in a language other than the UI's (the
 *  currency picker's search matches the translated name in the language the
 *  caller holds). Same fallback rules as currencyDisplayName. */
export function currencyDisplayNameIn(code: string, fallbackName: string, language: string): string {
  const displayNames = displayNamesFor(language)
  if (!displayNames) return fallbackName
  try {
    const name = displayNames.of(code)
    return name !== undefined && name !== code ? name : fallbackName
  } catch {
    return fallbackName
  }
}

export function currencyDisplayName(code: string, fallbackName: string): string {
  return currencyDisplayNameIn(code, fallbackName, getLanguage())
}

/** A currency's option or row label: the code, a regular hyphen, then
 *  the name in the UI language - "PLN - Polish Zloty" (en), "PLN - złoty
 *  polski" (pl). The separator keeps the shape the option lists already
 *  had, so English labels do not change. Callers pass the catalog name
 *  as the fallback. */
export function currencyLabel(code: string, fallbackName: string): string {
  return `${code} - ${currencyDisplayName(code, fallbackName)}`
}
