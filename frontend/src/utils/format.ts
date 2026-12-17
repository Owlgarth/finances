import { format, isValid, parse, parseISO } from 'date-fns'
import { enUS, type Locale } from 'date-fns/locale'

/**
 * Module-level formatting configuration (setAuthToken precedent: an external
 * store with a setter, no React state). LanguageContext applies it on init,
 * on language/number-format changes, and when authenticated preferences
 * arrive (server wins).
 *
 * numberStyle drives digit separators in formatAmount/formatPeriodRange:
 *   'en' -> grouping ','  decimal '.'   (byte-identical to the previous behavior)
 *   'eu' -> grouping NBSP decimal ','   (NBSP written as the escaped literal
 *          '\u00A0' per the invisible-character rule; never a raw 0xC2 0xA0 byte)
 * dateLocale supplies month names for formatPeriodRange's display patterns.
 * language is the UI language's registry code ('en', 'uk', 'pl') - the same
 * code getDateLocale maps to dateLocale. formatFullDate reads it to pick
 * its month-first shape only for en; every other consumer takes the tag
 * through getLanguage (Intl.DisplayNames currency names in currencies.ts).
 * The initializer's
 * defaults only stand until LanguageProvider's first render applies the
 * real ones.
 */
export interface FormattingConfig {
  numberStyle: 'en' | 'eu'
  dateLocale: Locale
  language: string
}

let formattingConfig: FormattingConfig = { numberStyle: 'en', dateLocale: enUS, language: 'en' }

export function configureFormatting(cfg: FormattingConfig): void {
  formattingConfig = cfg
}

/** Read-only separator-style lookup for number rendering outside
 *  formatAmount (e.g. compact chart-axis formatters) - does not weaken the
 *  singleton. */
export function getNumberStyle(): FormattingConfig['numberStyle'] {
  return formattingConfig.numberStyle
}

/** Read-only UI-language lookup for rendering that takes a language tag
 *  rather than a date-fns locale (currencies.ts names currencies through
 *  Intl.DisplayNames) - does not weaken the singleton. */
export function getLanguage(): string {
  return formattingConfig.language
}

/**
 * Format a monetary value with thousands and decimal separators per the
 * configured numberStyle ('en': 1,234.56; 'eu': 1\u00A0234,56), 2 decimal places.
 *
 * Accepts the raw Decimal string from the backend (precision-safe for large
 * values like "123456789012345.67") or a number. Negatives render with a
 * leading minus sign.
 *
 * Currency is a display concern handled at the call site (symbol after the
 * number, space-separated). Pass `currency` only when you want it appended to
 * the formatted string; otherwise render it as a separate element.
 */
export function formatAmount(value: string | number, currency?: string): string {
  // String-based formatting preserves full Decimal precision from the backend
  // and avoids parseFloat, which loses precision for large values. Rounding to
  // 2 decimals uses integer (BigInt) arithmetic so a 3rd-digit carry propagates
  // correctly (e.g. 9.999 -> 10.00) without floating-point error.
  const total = String(value)
  const isNegative = total.startsWith('-')
  const abs = isNegative ? total.slice(1) : total
  const [rawInt, decPart = ''] = abs.split('.')
  const intPart = rawInt || '0'

  // Keep 2 decimals; inspect the 3rd to decide rounding (padEnd so a short/no
  // decimal part still yields a 3rd digit to test, defaulting to "no round up").
  const decPadded = decPart.padEnd(3, '0').slice(0, 3)
  const keep = decPadded.slice(0, 2)
  const roundUp = decPadded[2] >= '5'

  // combined = intPart concatenated with the 2 kept decimals (the value × 100 as an integer string).
  let combined = intPart + keep
  if (roundUp) {
    combined = String(BigInt(combined) + 1n)
  }
  // Ensure at least 3 digits (one integer + two decimals) so the split below is
  // correct even when a carry shortens the string (e.g. 0.009 -> combined "1" -> "001" -> "0.01").
  combined = combined.padStart(3, '0')

  const newDec = combined.slice(-2)
  const newInt = combined.slice(0, -2) || '0'
  const groupingSeparator = formattingConfig.numberStyle === 'eu' ? '\u00A0' : ','
  const decimalSeparator = formattingConfig.numberStyle === 'eu' ? ',' : '.'
  const formattedInt = newInt.replace(/\B(?=(\d{3})+(?!\d))/g, groupingSeparator)

  const sign = isNegative ? '-' : ''
  const base = `${sign}${formattedInt}${decimalSeparator}${newDec}`
  return currency ? `${base} ${currency}` : base
}

/**
 * Parse a money string into signed integer cents (BigInt), rounding half-up
 * beyond 2 decimals - the same 3rd-digit rule formatAmount applies for
 * display. String/BigInt only, no parseFloat: backend Decimals up to 17
 * digits (see formatAmount's doc comment) keep exact cents.
 */
function toCents(value: string | number): bigint {
  const total = String(value)
  const isNegative = total.startsWith('-')
  const abs = isNegative ? total.slice(1) : total
  const [rawInt, decPart = ''] = abs.split('.')
  const intPart = rawInt || '0'
  // Same 3rd-digit round-up idiom as formatAmount.
  const decPadded = decPart.padEnd(3, '0').slice(0, 3)
  const roundUp = decPadded[2] >= '5'
  const cents = BigInt(intPart + decPadded.slice(0, 2)) + (roundUp ? 1n : 0n)
  return isNegative ? -cents : cents
}

/**
 * Exact decimal subtraction of two money strings: a - b, as a 2-decimal
 * string. e.g. subtractAmounts('10.00', '12.50') === '-2.50',
 * subtractAmounts('10', '10') === '0.00'. For persisted deltas computed from
 * backend Decimal strings - never parseFloat (money rule, see formatAmount).
 * Inputs with more than 2 decimals round half-up via toCents.
 */
export function subtractAmounts(a: string, b: string): string {
  const diff = toCents(a) - toCents(b)
  const isNegative = diff < 0n
  const abs = (isNegative ? -diff : diff).toString().padStart(3, '0')
  return `${isNegative ? '-' : ''}${abs.slice(0, -2) || '0'}.${abs.slice(-2)}`
}

/**
 * Exact decimal sum of a list of money strings, as a 2-decimal string.
 * For column totals computed from backend Decimal strings - never
 * parseFloat (money rule, see formatAmount). Inputs with more than 2
 * decimals round half-up via toCents; an empty list sums to '0.00', and
 * a zero sum is never '-0.00' (BigInt sums have no negative zero).
 *
 * Worked examples (docblock examples are the contract - the frontend
 * has no test runner, so they are the review reference; keep them in
 * sync if the behavior ever changes):
 *   sumAmounts(['10.00', '20.50', '30.25']) === '60.75'
 *   sumAmounts(['0.10', '0.20']) === '0.30'
 *   sumAmounts(['-5.00', '2.50']) === '-2.50'
 *   sumAmounts([]) === '0.00'
 *   sumAmounts(['123456789012345.67', '0.33']) === '123456789012346.00'
 *     (17-integer-digit Decimals lose their last cent through parseFloat)
 */
export function sumAmounts(values: string[]): string {
  const total = values.reduce((acc, value) => acc + toCents(value), 0n)
  const isNegative = total < 0n
  const abs = (isNegative ? -total : total).toString().padStart(3, '0')
  return `${isNegative ? '-' : ''}${abs.slice(0, -2) || '0'}.${abs.slice(-2)}`
}

/**
 * Exact proration of a money string by numerator/denominator, as a
 * 2-decimal string: whole x numerator / denominator in BigInt cents,
 * rounded half-up. Never a float, because a claim decided against the
 * result (an under/over even-pace figure whose sign picks a sentence)
 * can flip at exact equality when the reference figure carries float
 * error. `denominator` is a positive count (a period's days); a
 * non-positive one has no share to prorate and returns '0.00'.
 *
 * Worked examples (docblock examples are the contract - the frontend
 * has no test runner, so they are the review reference; keep them in
 * sync if the behavior ever changes):
 *   prorateAmount('300.00', 17, 30) === '170.00'
 *   prorateAmount('100.00', 1, 3) === '33.33'
 *   prorateAmount('100.00', 2, 3) === '66.67'   (3333.33... and 6666.66... cents round half-up)
 *   prorateAmount('100.00', 30, 30) === '100.00'
 *   prorateAmount('0.00', 17, 30) === '0.00'
 *   prorateAmount('10.00', 5, 0) === '0.00'
 *   prorateAmount('0.05', 1, 2) === '0.03'      (0.025 rounds half-up on the 3rd digit)
 */
export function prorateAmount(whole: string, numerator: number, denominator: number): string {
  if (denominator <= 0) return '0.00'
  const cents = toCents(whole)
  // Doubling both sides before the truncating division moves the rounding
  // point to half-up without floats; the result is exact cents.
  const prorated = (cents * BigInt(numerator) * 2n + BigInt(denominator)) / (BigInt(denominator) * 2n)
  const isNegative = prorated < 0n
  const abs = (isNegative ? -prorated : prorated).toString().padStart(3, '0')
  return `${isNegative ? '-' : ''}${abs.slice(0, -2) || '0'}.${abs.slice(-2)}`
}

/**
 * Exact share test: is `part` MORE than `shareBps` basis points (a
 * 10,000th) of `whole`? Cross-multiplied in BigInt cents, so there is no
 * division and no rounding, and an exact tie reads "not more". A whole of
 * zero or less has no share to exceed and returns false; `shareBps` is an
 * integer. Inputs with more than 2 decimals round half-up via toCents.
 *
 * Worked examples (docblock examples are the contract - the frontend
 * has no test runner, so they are the review reference; keep them in
 * sync if the behavior ever changes):
 *   exceedsShare('60.00', '100.00', 5833) === true    // 60% is more than 58.33%
 *   exceedsShare('58.33', '100.00', 5833) === false   // exactly at the share is not more
 *   exceedsShare('58.34', '100.00', 5833) === true    // one cent past it
 *   exceedsShare('24.00', '40.00', 5833) === true     // the share decides, not the amount
 *   exceedsShare('0.10', '0.30', 3333) === true       // a third is 3333.33 basis points
 *   exceedsShare('10.00', '0.00', 500) === false      // no plan: no share to exceed
 *   exceedsShare('-5.00', '100.00', 0) === false      // a refund is above no share
 *   exceedsShare('123456789012345.67', '246913578024691.34', 5000) === false
 *     (an exact half is not more, at a size floats cannot hold)
 */
export function exceedsShare(part: string, whole: string, shareBps: number): boolean {
  const wholeCents = toCents(whole)
  if (wholeCents <= 0n) return false
  return toCents(part) * 10000n > BigInt(shareBps) * wholeCents
}

/**
 * Name a custom budget period from its ISO date range (yyyy-MM-dd):
 * "04 Sep – 03 Oct 2026" - zero-padded days, abbreviated months, en dash.
 * Mirrors the backend's derived-period naming (budgeting/services.py,
 * PeriodService.compute_range: f'{start:%d %b} – {end:%d %b %Y}') so
 * hand-created custom periods read like derived weeks-cadence ones.
 * parseISO reads date-only strings as local time - no UTC-midnight day
 * shift in negative-offset zones (unlike new Date('yyyy-mm-dd')).
 *
 * configureFormatting deliberately has no effect on this function: its
 * output is persisted as period.name and must stay byte-identical to the
 * backend mirror regardless of the active number style or date locale.
 */
export function formatPeriodName(startIso: string, endIso: string): string {
  return `${format(parseISO(startIso), 'dd MMM')} – ${format(parseISO(endIso), 'dd MMM y')}`
}

/**
 * Format a period's date range for the PeriodPicker rows (and any other short
 * period-range display): "Apr 1 - Apr 30" within one year, "Dec 28 2025 -
 * Jan 3 2026" across years (en style); "01.04 - 30.04" / "28.12.2025 -
 * 03.01.2026" (eu style).
 *
 * Style- and locale-aware: the separator style comes from the module-level
 * formatting config, and month names follow the configured date-fns locale
 * (passed unconditionally, so any shape containing name tokens localizes
 * with the UI language; eu shapes are numeric).
 *
 * Worked examples (these docblock examples are the contract for the en
 * shapes - the frontend has no test runner, so they are the review
 * reference; keep them in sync if the formats ever change):
 *   en style (default):
 *     formatPeriodRange('2026-04-01', '2026-04-30') === 'Apr 1 - Apr 30'
 *     formatPeriodRange('2028-02-01', '2028-02-29') === 'Feb 1 - Feb 29'
 *     formatPeriodRange('2026-01-05', '2026-01-11') === 'Jan 5 - Jan 11'
 *     formatPeriodRange('2025-12-28', '2026-01-03') === 'Dec 28 2025 - Jan 3 2026'
 *     formatPeriodRange('2026-11-15', '2027-02-28') === 'Nov 15 2026 - Feb 28 2027'
 *     formatPeriodRange('2026-07-01', '2026-09-30', { withYears: true })
 *       === 'Jul 1 2026 - Sep 30 2026'
 *   eu style (configureFormatting({ numberStyle: 'eu', ... }) active):
 *     formatPeriodRange('2026-04-01', '2026-04-30') === '01.04 - 30.04'
 *     formatPeriodRange('2025-12-28', '2026-01-03') === '28.12.2025 - 03.01.2026'
 *     formatPeriodRange('2026-07-01', '2026-09-30', { withYears: true })
 *       === '01.07.2026 - 30.09.2026'
 *
 * ADJACENCY WARNING - deliberately different from formatPeriodName above,
 * which mirrors the backend's derived-period naming (zero-padded days, an
 * en-dash separator, year only on the end, e.g. "04 Sep" en-dash "03 Oct
 * 2026") and must stay byte-identical to it (hand-created periods persist it
 * as their name). Do NOT unify the two formats. This one is a display-only
 * context-selector range: month-first, no leading zeros, year on
 * BOTH endpoints or neither, regular hyphen " - " separator, no same-month
 * compression - same function, style-aware since the number-format
 * preference exists (the eu style changes the date shapes only; the " - "
 * separator itself stays in both styles).
 *
 * parseISO reads date-only strings as local time - no UTC-midnight day shift
 * in negative-offset zones (see formatPeriodName's note).
 */
export function formatPeriodRange(
  startIso: string,
  endIso: string,
  opts?: { withYears?: boolean },
): string {
  const withYears = opts?.withYears === true || startIso.slice(0, 4) !== endIso.slice(0, 4)
  const { numberStyle, dateLocale } = formattingConfig
  const pattern = numberStyle === 'eu'
    ? (withYears ? 'dd.MM.yyyy' : 'dd.MM')
    : (withYears ? 'MMM d y' : 'MMM d')
  return `${format(parseISO(startIso), pattern, { locale: dateLocale })} - ${format(parseISO(endIso), pattern, { locale: dateLocale })}`
}

/**
 * Stand-alone month and year for a date inside the month being labeled
 * ("October 2026" / "październik 2026" / "жовтень 2026"): the Planned
 * month stepper display, period names (displayPeriodName below), and any
 * other month-scoped caption. Any day of the month yields the same label
 * - pass whichever bound is in hand.
 *
 * The month is the STAND-ALONE form (the LLLL token), not the date-phrase
 * form (MMMM). Polish and Ukrainian spell a month two ways: the genitive
 * a date phrase takes ("października 2026", as after a day number) and
 * the nominative used when the month is named on its own ("październik
 * 2026"). A stepper label and a period name are stand-alone captions, so
 * they take the nominative; the date-phrase token there reads as a date
 * with its day missing. English has one spelling, so its label is the
 * same under either token.
 *
 * Month names come from the configured date-fns locale (the same
 * unconditional `{ locale }` wiring formatPeriodRange uses, so the label
 * tracks the UI language; LanguageContext applies it on language
 * changes). Month names NEVER go in the i18n catalogs - the locale owns
 * them. numberStyle deliberately has no effect: this is a label, not a
 * data range, so there are no separators to restyle.
 *
 * Worked examples (docblock examples are the contract - the frontend
 * has no test runner, so they are the review reference; keep them in
 * sync if the format ever changes):
 *   enUS locale (default): formatMonthYear('2026-10-01') === 'October 2026'
 *   pl locale:             formatMonthYear('2026-10-17') === 'październik 2026'
 *   uk locale:             formatMonthYear('2026-10-31') === 'жовтень 2026'
 *   year boundary:         formatMonthYear('2027-01-01') === 'January 2027'
 *   the genitive, for contrast (pl, the date-phrase token): 'października 2026'
 *
 * parseISO reads date-only strings as local time - no UTC-midnight day
 * shift in negative-offset zones (see formatPeriodName's note).
 */
export function formatMonthYear(isoDate: string): string {
  return format(parseISO(isoDate), 'LLLL y', { locale: formattingConfig.dateLocale })
}

/**
 * The month and year a date phrase names ("since December 2025"): the
 * date-phrase form (MMMM), not the stand-alone token formatMonthYear
 * uses. Polish and Ukrainian spell the month in the genitive when a
 * phrase wraps it ("od grudnia 2025", "з грудня 2025"); the stand-alone
 * nominative there reads as a caption, not a date phrase. Any day of
 * the month yields the same label - pass whichever bound is in hand.
 *
 * Same unconditional `{ locale }` wiring as formatMonthYear.
 *
 * Worked examples (docblock examples are the contract - the frontend
 * has no test runner, so they are the review reference; keep them in
 * sync if the behavior ever changes):
 *   enUS locale (default): formatMonthPhrase('2026-10-01') === 'October 2026'
 *   pl locale:             formatMonthPhrase('2026-10-17') === 'października 2026'
 *   uk locale:             formatMonthPhrase('2026-10-31') === 'жовтня 2026'
 *
 * parseISO reads date-only strings as local time - no UTC-midnight day
 * shift in negative-offset zones (see formatPeriodName's note).
 */
export function formatMonthPhrase(isoDate: string): string {
  return format(parseISO(isoDate), 'MMMM y', { locale: formattingConfig.dateLocale })
}

/**
 * Parse a stored period name as the canonical English weeks template
 * ("04 Sep – 03 Oct 2026") and return its own two dates, or null when the
 * name is not that template. Both halves parse against enUS (the locale
 * the backend's names are written in), and the parsed pair must re-render
 * byte-identically to the stored name, so a loosely similar typed name (a
 * missing leading zero, different spacing) does not match. The fixed
 * reference date only fills fields the template omits; the start's year is
 * never read, since the template carries a year on the end date alone.
 */
function parseWeeksTemplateName(name: string): { start: Date; end: Date } | null {
  const separator = ' – '
  const separatorIndex = name.indexOf(separator)
  if (separatorIndex === -1) return null
  const refDate = new Date(2000, 0, 1)
  const start = parse(name.slice(0, separatorIndex), 'dd MMM', refDate, { locale: enUS })
  const end = parse(name.slice(separatorIndex + separator.length), 'dd MMM y', refDate, {
    locale: enUS,
  })
  if (!isValid(start) || !isValid(end)) return null
  const roundTrip = `${format(start, 'dd MMM', { locale: enUS })} – ${format(end, 'dd MMM y', { locale: enUS })}`
  return roundTrip === name ? { start, end } : null
}

/**
 * The name a period shows in the UI: a period the app named is shown in
 * the UI language; any other period keeps the name it was stored with.
 *
 * Stored names are never rewritten (they stay what the backend wrote, in
 * English, for every other reader of the data), so the display name is
 * derived at render time. The test for "the app named this one" runs in
 * one of two forms. Monthly: byte equality with the English month name
 * of the period's start date, strftime('%B %Y') in the backend's C
 * locale, the same text date-fns gives for enUS with formatMonthYear's
 * pattern. Weeks: the stored name matches the English day-and-abbreviated-
 * month template (zero-padded days, en-dash separator, year on the end -
 * the exact text formatPeriodName returns); the name is parsed against
 * enUS for its own two dates and those dates are re-rendered in the
 * configured locale. Parsing the name rather than comparing it against
 * the row's dates keeps a weeks name localizable whatever the row
 * carries: the backend names a weeks period after clamping its range,
 * but rows stored by older builds (and the next-period preview) can hold
 * a name of the pre-clamp range. The weeks match is canonical - the
 * parsed dates must re-render byte-identically to the stored name - so
 * a loosely similar typed name (a missing leading zero, different
 * spacing) passes through. Both tests always run against enUS:
 * compared against the configured date locale they would never match
 * outside English, and the stored English name would leak through. The
 * two tests cannot collide, since a range string never equals a
 * "Month YYYY" string. A monthly period keeps its month even when its
 * range is clamped against a neighbouring period (the clamp moves the
 * start day, never the month), so the monthly test holds for clamped
 * periods too. Typed custom names match neither form and pass through
 * unchanged, and a period renamed after creation keeps its typed name.
 * A custom period left on the name the period modal suggests
 * (formatPeriodName's output) is indistinguishable from an app-named
 * one and is localized with it; the same holds for one deliberately
 * typed as "November 2026" with a November 2026 start.
 *
 * Worked examples (docblock examples are the contract - every example
 * line is pinned by format.test.ts; keep them in sync if the behavior
 * ever changes):
 *   enUS locale (default):
 *     displayPeriodName({ name: 'November 2026', start_date: '2026-11-01' }) === 'November 2026'
 *   pl locale:
 *     displayPeriodName({ name: 'November 2026', start_date: '2026-11-01' }) === 'listopad 2026'
 *     displayPeriodName({ name: 'November 2026', start_date: '2026-11-14' }) === 'listopad 2026'
 *       (a start clamped to mid-month: any day of the month reads the same)
 *   uk locale:
 *     displayPeriodName({ name: 'November 2026', start_date: '2026-11-01' }) === 'листопад 2026'
 *   an app-named weeks period (the stored name is the English template of
 *   its own two dates; the row's dates are not consulted):
 *     displayPeriodName({ name: '04 Sep – 03 Oct 2026', start_date: '2026-09-04',
 *       end_date: '2026-10-03' }) === '04 Sep – 03 Oct 2026'
 *       (enUS: the localized form is the stored name byte for byte)
 *     displayPeriodName({ name: '04 Sep – 03 Oct 2026', start_date: '2026-09-04',
 *       end_date: '2026-10-03' }) === '04 wrz – 03 paź 2026'
 *       (pl locale)
 *     displayPeriodName({ name: '04 Sep – 03 Oct 2026', start_date: '2026-09-04',
 *       end_date: '2026-10-03' }) === '04 верес. – 03 жовт. 2026'
 *       (uk locale)
 *   names that match no template stay as stored (pl locale):
 *     displayPeriodName({ name: 'November 2026', start_date: '2026-10-01' }) === 'November 2026'
 *     displayPeriodName({ name: 'Wakacje', start_date: '2026-07-01' }) === 'Wakacje'
 *     displayPeriodName({ name: 'Wakacje', start_date: '2026-09-04',
 *       end_date: '2026-10-03' }) === 'Wakacje'
 *       (a renamed weeks period)
 *     displayPeriodName({ name: '4 Sep – 03 Oct 2026', start_date: '2026-09-04',
 *       end_date: '2026-10-03' }) === '4 Sep – 03 Oct 2026'
 *       (a missing leading zero: not the canonical template, stays as typed)
 *     displayPeriodName({ name: '04 Sep – 03 Oct 2026', start_date: '2026-09-28',
 *       end_date: '2026-10-03' }) === '04 wrz – 03 paź 2026'
 *       (a weeks name stored before its range was clamped: the name's own
 *       dates render localized although the row's dates are clamped)
 *
 * parseISO reads date-only strings as local time - no UTC-midnight day
 * shift in negative-offset zones (see formatPeriodName's note).
 */
export function displayPeriodName(period: {
  name: string;
  start_date: string;
  end_date?: string;
}): string {
  const { dateLocale } = formattingConfig
  const weeksDates = parseWeeksTemplateName(period.name)
  if (weeksDates) {
    return `${format(weeksDates.start, 'dd MMM', { locale: dateLocale })} – ${format(weeksDates.end, 'dd MMM y', { locale: dateLocale })}`
  }
  const autoName = format(parseISO(period.start_date), 'LLLL y', { locale: enUS })
  return period.name === autoName ? formatMonthYear(period.start_date) : period.name
}

/**
 * Short month label for a chart axis: the abbreviated month alone
 * ("Nov") or with a two-digit year ("Nov 26"), in the configured
 * date-fns locale ("lis" / "листоп." in Polish and Ukrainian). The
 * caller decides which labels carry the year, so one axis can mix both
 * shapes. Abbreviated months have a single spelling in every shipped
 * language, so no stand-alone token is needed here (contrast
 * formatMonthYear).
 *
 * Same unconditional `{ locale }` wiring as formatMonthYear. numberStyle
 * deliberately has no effect: an axis label has no separators to restyle.
 *
 * Worked examples (docblock examples are the contract - the frontend
 * has no test runner, so they are the review reference; keep them in
 * sync if the formats ever change):
 *   enUS locale (default): formatMonthShort('2026-11-01', false) === 'Nov'
 *                         formatMonthShort('2026-11-01', true) === 'Nov 26'
 *   pl locale:             formatMonthShort('2026-11-01', false) === 'lis'
 *                         formatMonthShort('2026-11-01', true) === 'lis 26'
 *   uk locale:             formatMonthShort('2026-11-01', false) === 'листоп.'
 *                         formatMonthShort('2026-11-01', true) === 'листоп. 26'
 *
 * parseISO reads date-only strings as local time - no UTC-midnight day
 * shift in negative-offset zones (see formatPeriodName's note).
 */
export function formatMonthShort(isoDate: string, withYear: boolean): string {
  return format(parseISO(isoDate), withYear ? 'MMM yy' : 'MMM', { locale: formattingConfig.dateLocale })
}

/**
 * Slot labels for the DateQuickPick control: the day-before slot's weekday
 * name ('weekday' variant), or a custom-picked date ('date' variant) shown
 * in the third slot so a far pick stays visible.
 *
 * Locale- and style-aware on the same seam as formatPeriodRange: names come
 * from the configured date-fns locale (passed unconditionally so they track
 * the UI language), and the 'date' variant follows the number style - 'en'
 * month-name shapes vs 'eu' numeric dd.MM shapes. The 'date' variant
 * carries the year only when it differs from the current one (the same
 * auto-year shape formatPeriodRange applies across new-year boundaries):
 * same-year labels stay short, a far-past or future pick stays unambiguous.
 *
 * Worked examples (docblock examples are the contract - the frontend has no
 * test runner, so they are the review reference; keep them in sync if the
 * formats ever change):
 *   'weekday', enUS (default): formatQuickPickDate('2026-11-17', 'weekday') === 'Tuesday'
 *   'weekday', pl locale:      formatQuickPickDate('2026-11-17', 'weekday') === 'wtorek'
 *   'weekday', uk locale:      formatQuickPickDate('2026-11-17', 'weekday') === 'вівторок'
 *   'date', en style, same year (run during 2026):
 *     formatQuickPickDate('2026-05-05', 'date') === 'May 5'
 *   'date', eu style, same year:
 *     formatQuickPickDate('2026-05-05', 'date') === '05.05'
 *   'date', en style, other year:
 *     formatQuickPickDate('2020-05-05', 'date') === 'May 5 2020'
 *   'date', eu style, other year:
 *     formatQuickPickDate('2020-05-05', 'date') === '05.05.2020'
 *   'date', pl locale, other year:
 *     formatQuickPickDate('2020-05-05', 'date') === 'maj 5 2020'
 *   'date', uk locale, other year:
 *     formatQuickPickDate('2020-05-05', 'date') === 'трав. 5 2020'
 *
 * parseISO reads date-only strings as local time - no UTC-midnight day
 * shift in negative-offset zones (see formatPeriodName's note).
 */
export function formatQuickPickDate(isoDate: string, variant: 'weekday' | 'date'): string {
  const date = parseISO(isoDate)
  const { numberStyle, dateLocale } = formattingConfig
  if (variant === 'weekday') {
    return format(date, 'EEEE', { locale: dateLocale })
  }
  const withYear = date.getFullYear() !== new Date().getFullYear()
  const pattern = numberStyle === 'eu'
    ? (withYear ? 'dd.MM.yyyy' : 'dd.MM')
    : (withYear ? 'MMM d y' : 'MMM d')
  return format(date, pattern, { locale: dateLocale })
}

/**
 * One date in words, with its year, for places that restate a single
 * stored date inside a sentence (the recurring rule form's schedule
 * summary): "Nov 17 2026" (en style) or "17.11.2026" (eu style), month
 * names from the configured date-fns locale. The en style is month-first
 * only in English: Polish and Ukrainian read day-month-year
 * ("17 lis 2026", "17 листоп. 2026"), and any future language defaults to
 * the same day-first shape (the international norm).
 *
 * Worked examples (docblock examples are the contract - the frontend has no
 * test runner, so they are the review reference; keep them in sync if the
 * format ever changes):
 *   en style, enUS locale (default): formatFullDate('2026-11-17') === 'Nov 17 2026'
 *   eu style:                      formatFullDate('2026-11-17') === '17.11.2026'
 *   pl locale, en style:           formatFullDate('2026-11-17') === '17 lis 2026'
 *   uk locale, en style:           formatFullDate('2026-11-17') === '17 листоп. 2026'
 *
 * parseISO reads date-only strings as local time - no UTC-midnight day
 * shift in negative-offset zones (see formatPeriodName's note).
 */
export function formatFullDate(isoDate: string): string {
  const { numberStyle, language } = formattingConfig
  const pattern = numberStyle === 'eu'
    ? 'dd.MM.yyyy'
    : (language === 'en' ? 'MMM d y' : 'd MMM y')
  return format(parseISO(isoDate), pattern, { locale: formattingConfig.dateLocale })
}

/**
 * A day-and-month date phrase without the year: "17 November" (en),
 * "17 listopada" (pl), "17 листопада" (uk). The 'd MMMM' token is what a
 * date phrase inside a sentence takes in the Slavic languages - the
 * genitive month form - while a stand-alone caption naming the month
 * takes the nominative token ('LLLL', see formatMonthYear). Month names
 * come from the configured date-fns locale, never a catalog.
 *
 * Worked examples (docblock examples are the contract - the frontend
 * has no test runner, so they are the review reference; keep them in
 * sync if the format ever changes):
 *   enUS locale (default): formatDayMonth('2026-11-17') === '17 November'
 *   pl locale:             formatDayMonth('2026-11-17') === '17 listopada'
 *   uk locale:             formatDayMonth('2026-11-17') === '17 листопада'
 *
 * parseISO reads date-only strings as local time - no UTC-midnight day
 * shift in negative-offset zones (see formatPeriodName's note).
 */
export function formatDayMonth(isoDate: string): string {
  return format(parseISO(isoDate), 'd MMMM', { locale: formattingConfig.dateLocale })
}

/**
 * A compact date for tight list rows: "25 Oct" (en), "25 paź" (pl),
 * "25 жовт." (uk) - day and abbreviated month, no weekday. The year rides
 * along only when the date sits outside the current one (the same auto-year
 * shape formatQuickPickDate applies), so a planned date in another year
 * stays unambiguous among mostly this-year rows.
 *
 * Abbreviated months come from the configured date-fns locale (the same
 * unconditional `{ locale }` wiring formatDayMonth uses, so the label
 * tracks the UI language); the Slavic spellings keep the locale's own dot
 * (uk abbreviates with one, pl without). numberStyle deliberately has no
 * effect: this is a month-name shape, not a numeric one (contrast
 * formatFullDate).
 *
 * Worked examples (docblock examples are the contract - the frontend has no
 * test runner, so they are the review reference; keep them in sync if the
 * format ever changes):
 *   enUS locale (default, run during 2026): formatShortDate('2026-10-25') === '25 Oct'
 *   pl locale:                              formatShortDate('2026-10-25') === '25 paź'
 *   uk locale:                              formatShortDate('2026-10-25') === '25 жовт.'
 *   other year (enUS):                      formatShortDate('2027-10-25') === '25 Oct 2027'
 *
 * parseISO reads date-only strings as local time - no UTC-midnight day
 * shift in negative-offset zones (see formatPeriodName's note).
 */
export function formatShortDate(isoDate: string): string {
  const date = parseISO(isoDate)
  const withYear = date.getFullYear() !== new Date().getFullYear()
  return format(date, withYear ? 'd MMM y' : 'd MMM', { locale: formattingConfig.dateLocale })
}

/**
 * A weekday-first date for list rows: "Sun 25 Oct" (en), "niedz. 25 paź"
 * (pl), "нед 25 жовт." (uk) - formatShortDate with the abbreviated weekday
 * in front, so a planned row reads at a glance without opening it. The
 * year rides along only when the date sits outside the current one (the
 * same auto-year shape formatQuickPickDate applies).
 *
 * Weekday and month abbreviations both come from the configured date-fns
 * locale; the Slavic dot conventions are the locale's own (pl abbreviates
 * weekdays with a dot and months without, uk the reverse).
 *
 * Worked examples (docblock examples are the contract - the frontend has no
 * test runner, so they are the review reference; keep them in sync if the
 * format ever changes):
 *   enUS locale (default, run during 2026): formatWeekdayDate('2026-10-25') === 'Sun 25 Oct'
 *   pl locale:                              formatWeekdayDate('2026-10-25') === 'niedz. 25 paź'
 *   uk locale:                              formatWeekdayDate('2026-10-25') === 'нед 25 жовт.'
 *   other year (enUS):                      formatWeekdayDate('2027-10-25') === 'Mon 25 Oct 2027'
 *
 * parseISO reads date-only strings as local time - no UTC-midnight day
 * shift in negative-offset zones (see formatPeriodName's note).
 */
export function formatWeekdayDate(isoDate: string): string {
  const date = parseISO(isoDate)
  const withYear = date.getFullYear() !== new Date().getFullYear()
  return format(date, withYear ? 'EEE d MMM y' : 'EEE d MMM', { locale: formattingConfig.dateLocale })
}
