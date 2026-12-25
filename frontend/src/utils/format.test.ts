import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enUS, pl, uk, type Locale } from 'date-fns/locale'
import {
  configureFormatting,
  displayPeriodName,
  exceedsShare,
  formatDayMonth,
  formatFullDate,
  formatMonthPhrase,
  formatMonthShort,
  formatMonthYear,
  formatPeriodRange,
  formatQuickPickDate,
  formatShortDate,
  formatWeekdayDate,
  prorateAmount,
  sumAmounts,
  type FormattingConfig,
} from './format'

// The "Worked examples" docblocks in utils/format.ts are the contract: every
// example line is pinned here as a test, so a format change that breaks a
// documented shape fails the suite instead of passing review by hand.
//
// The clock is pinned to 2026 because the auto-year shapes (formatQuickPickDate's
// 'date' variant, formatShortDate, formatWeekdayDate) show the year only outside
// the current one; without the pin those examples would start failing on
// January 1st.
const PINNED_NOW = new Date(2026, 5, 15, 12, 0, 0)

const EN_DEFAULT: FormattingConfig = { numberStyle: 'en', dateLocale: enUS, language: 'en' }

function useNumberStyle(numberStyle: FormattingConfig['numberStyle']): void {
  configureFormatting({ ...EN_DEFAULT, numberStyle })
}

function useDateLocale(dateLocale: Locale, language: string): void {
  configureFormatting({ numberStyle: 'en', dateLocale, language })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(PINNED_NOW)
})

afterEach(() => {
  vi.useRealTimers()
  configureFormatting(EN_DEFAULT)
})

describe('sumAmounts', () => {
  it('sums exact money strings', () => {
    expect(sumAmounts(['10.00', '20.50', '30.25'])).toBe('60.75')
  })

  it('adds decimals that floats would garble', () => {
    expect(sumAmounts(['0.10', '0.20'])).toBe('0.30')
  })

  it('handles a negative summand', () => {
    expect(sumAmounts(['-5.00', '2.50'])).toBe('-2.50')
  })

  it('sums an empty list to zero', () => {
    expect(sumAmounts([])).toBe('0.00')
  })

  it('keeps the last cent of a 17-integer-digit Decimal', () => {
    expect(sumAmounts(['123456789012345.67', '0.33'])).toBe('123456789012346.00')
  })
})

describe('prorateAmount', () => {
  it('prorates whole cents exactly', () => {
    expect(prorateAmount('300.00', 17, 30)).toBe('170.00')
  })

  it('rounds one third down', () => {
    expect(prorateAmount('100.00', 1, 3)).toBe('33.33')
  })

  it('rounds two thirds up', () => {
    expect(prorateAmount('100.00', 2, 3)).toBe('66.67')
  })

  it('returns the full amount for the whole denominator', () => {
    expect(prorateAmount('100.00', 30, 30)).toBe('100.00')
  })

  it('prorates zero to zero', () => {
    expect(prorateAmount('0.00', 17, 30)).toBe('0.00')
  })

  it('returns zero for a non-positive denominator', () => {
    expect(prorateAmount('10.00', 5, 0)).toBe('0.00')
  })

  it('rounds half-up on the third digit', () => {
    expect(prorateAmount('0.05', 1, 2)).toBe('0.03')
  })
})

describe('exceedsShare', () => {
  it('is more than the share', () => {
    expect(exceedsShare('60.00', '100.00', 5833)).toBe(true)
  })

  it('is exactly at the share: not more', () => {
    expect(exceedsShare('58.33', '100.00', 5833)).toBe(false)
  })

  it('is one cent past the share', () => {
    expect(exceedsShare('58.34', '100.00', 5833)).toBe(true)
  })

  it('the share decides, not the amount', () => {
    expect(exceedsShare('24.00', '40.00', 5833)).toBe(true)
  })

  it('a third is 3333.33 basis points', () => {
    expect(exceedsShare('0.10', '0.30', 3333)).toBe(true)
  })

  it('a zero whole has no share to exceed', () => {
    expect(exceedsShare('10.00', '0.00', 500)).toBe(false)
  })

  it('a refund is above no share', () => {
    expect(exceedsShare('-5.00', '100.00', 0)).toBe(false)
  })

  it('an exact half is not more, at a size floats cannot hold', () => {
    expect(exceedsShare('123456789012345.67', '246913578024691.34', 5000)).toBe(false)
  })
})

describe('formatPeriodRange', () => {
  describe('en style (default)', () => {
    it('formats a within-year range without years', () => {
      expect(formatPeriodRange('2026-04-01', '2026-04-30')).toBe('Apr 1 - Apr 30')
    })

    it('formats a leap-day February', () => {
      expect(formatPeriodRange('2028-02-01', '2028-02-29')).toBe('Feb 1 - Feb 29')
    })

    it('formats a one-week range', () => {
      expect(formatPeriodRange('2026-01-05', '2026-01-11')).toBe('Jan 5 - Jan 11')
    })

    it('adds years automatically across a year boundary', () => {
      expect(formatPeriodRange('2025-12-28', '2026-01-03')).toBe('Dec 28 2025 - Jan 3 2026')
    })

    it('adds years automatically across a multi-month year boundary', () => {
      expect(formatPeriodRange('2026-11-15', '2027-02-28')).toBe('Nov 15 2026 - Feb 28 2027')
    })

    it('shows years on both endpoints when asked within one year', () => {
      expect(formatPeriodRange('2026-07-01', '2026-09-30', { withYears: true })).toBe(
        'Jul 1 2026 - Sep 30 2026',
      )
    })
  })

  describe('eu style', () => {
    beforeEach(() => useNumberStyle('eu'))

    it('formats a within-year range numerically', () => {
      expect(formatPeriodRange('2026-04-01', '2026-04-30')).toBe('01.04 - 30.04')
    })

    it('adds years automatically across a year boundary', () => {
      expect(formatPeriodRange('2025-12-28', '2026-01-03')).toBe('28.12.2025 - 03.01.2026')
    })

    it('shows years on both endpoints when asked', () => {
      expect(formatPeriodRange('2026-07-01', '2026-09-30', { withYears: true })).toBe(
        '01.07.2026 - 30.09.2026',
      )
    })
  })
})

describe('formatMonthYear', () => {
  it('names the month stand-alone in English', () => {
    expect(formatMonthYear('2026-10-01')).toBe('October 2026')
  })

  it('uses the nominative in Polish', () => {
    useDateLocale(pl, 'pl')
    expect(formatMonthYear('2026-10-17')).toBe('październik 2026')
  })

  it('uses the nominative in Ukrainian', () => {
    useDateLocale(uk, 'uk')
    expect(formatMonthYear('2026-10-31')).toBe('жовтень 2026')
  })

  it('crosses the year boundary', () => {
    expect(formatMonthYear('2027-01-01')).toBe('January 2027')
  })
})

describe('formatMonthPhrase', () => {
  it('names the month as a date phrase in English', () => {
    expect(formatMonthPhrase('2026-10-01')).toBe('October 2026')
  })

  it('uses the genitive in Polish', () => {
    useDateLocale(pl, 'pl')
    expect(formatMonthPhrase('2026-10-17')).toBe('października 2026')
  })

  it('uses the genitive in Ukrainian', () => {
    useDateLocale(uk, 'uk')
    expect(formatMonthPhrase('2026-10-31')).toBe('жовтня 2026')
  })
})

describe('displayPeriodName', () => {
  it('keeps the stored English monthly name in English', () => {
    expect(displayPeriodName({ name: 'November 2026', start_date: '2026-11-01' })).toBe(
      'November 2026',
    )
  })

  it('localizes an app-named period in Polish', () => {
    useDateLocale(pl, 'pl')
    expect(displayPeriodName({ name: 'November 2026', start_date: '2026-11-01' })).toBe(
      'listopad 2026',
    )
  })

  it('reads a clamped start as its month', () => {
    useDateLocale(pl, 'pl')
    expect(displayPeriodName({ name: 'November 2026', start_date: '2026-11-14' })).toBe(
      'listopad 2026',
    )
  })

  it('localizes an app-named period in Ukrainian', () => {
    useDateLocale(uk, 'uk')
    expect(displayPeriodName({ name: 'November 2026', start_date: '2026-11-01' })).toBe(
      'листопад 2026',
    )
  })

  it('keeps an app-named weeks period in English', () => {
    expect(
      displayPeriodName({
        name: '04 Sep – 03 Oct 2026',
        start_date: '2026-09-04',
        end_date: '2026-10-03',
      }),
    ).toBe('04 Sep – 03 Oct 2026')
  })

  it('localizes an app-named weeks period in Polish', () => {
    useDateLocale(pl, 'pl')
    expect(
      displayPeriodName({
        name: '04 Sep – 03 Oct 2026',
        start_date: '2026-09-04',
        end_date: '2026-10-03',
      }),
    ).toBe('04 wrz – 03 paź 2026')
  })

  it('localizes an app-named weeks period in Ukrainian', () => {
    useDateLocale(uk, 'uk')
    expect(
      displayPeriodName({
        name: '04 Sep – 03 Oct 2026',
        start_date: '2026-09-04',
        end_date: '2026-10-03',
      }),
    ).toBe('04 верес. – 03 жовт. 2026')
  })

  it('keeps a name that is not the English monthly name of its own start', () => {
    useDateLocale(pl, 'pl')
    expect(displayPeriodName({ name: 'November 2026', start_date: '2026-10-01' })).toBe(
      'November 2026',
    )
  })

  it('keeps a typed custom name', () => {
    useDateLocale(pl, 'pl')
    expect(displayPeriodName({ name: 'Wakacje', start_date: '2026-07-01' })).toBe('Wakacje')
  })

  it('keeps a renamed weeks period', () => {
    useDateLocale(pl, 'pl')
    expect(
      displayPeriodName({ name: 'Wakacje', start_date: '2026-09-04', end_date: '2026-10-03' }),
    ).toBe('Wakacje')
  })

  it('keeps a name that only nearly matches the weeks template', () => {
    useDateLocale(pl, 'pl')
    expect(
      displayPeriodName({
        name: '4 Sep – 03 Oct 2026',
        start_date: '2026-09-04',
        end_date: '2026-10-03',
      }),
    ).toBe('4 Sep – 03 Oct 2026')
  })

  it('localizes a weeks name stored before its range was clamped', () => {
    useDateLocale(pl, 'pl')
    expect(
      displayPeriodName({
        name: '04 Sep – 03 Oct 2026',
        start_date: '2026-09-28',
        end_date: '2026-10-03',
      }),
    ).toBe('04 wrz – 03 paź 2026')
  })
})

describe('formatMonthShort', () => {
  it('abbreviates the month in English, with the year on request', () => {
    expect(formatMonthShort('2026-11-01', false)).toBe('Nov')
    expect(formatMonthShort('2026-11-01', true)).toBe('Nov 26')
  })

  describe('pl', () => {
    beforeEach(() => useDateLocale(pl, 'pl'))

    it('abbreviates without the year', () => {
      expect(formatMonthShort('2026-11-01', false)).toBe('lis')
    })

    it('abbreviates with the year', () => {
      expect(formatMonthShort('2026-11-01', true)).toBe('lis 26')
    })
  })

  describe('uk', () => {
    beforeEach(() => useDateLocale(uk, 'uk'))

    it('abbreviates without the year, with the locale dot', () => {
      expect(formatMonthShort('2026-11-01', false)).toBe('листоп.')
    })

    it('abbreviates with the year', () => {
      expect(formatMonthShort('2026-11-01', true)).toBe('листоп. 26')
    })
  })
})

describe('formatQuickPickDate', () => {
  it('names the weekday in English', () => {
    expect(formatQuickPickDate('2026-11-17', 'weekday')).toBe('Tuesday')
  })

  it('names the weekday in Polish', () => {
    useDateLocale(pl, 'pl')
    expect(formatQuickPickDate('2026-11-17', 'weekday')).toBe('wtorek')
  })

  it('names the weekday in Ukrainian', () => {
    useDateLocale(uk, 'uk')
    expect(formatQuickPickDate('2026-11-17', 'weekday')).toBe('вівторок')
  })

  describe("'date' variant, en style", () => {
    it('stays short in the current year', () => {
      expect(formatQuickPickDate('2026-05-05', 'date')).toBe('May 5')
    })

    it('adds the year outside the current one', () => {
      expect(formatQuickPickDate('2020-05-05', 'date')).toBe('May 5 2020')
    })
  })

  describe("'date' variant, eu style", () => {
    beforeEach(() => useNumberStyle('eu'))

    it('stays short in the current year', () => {
      expect(formatQuickPickDate('2026-05-05', 'date')).toBe('05.05')
    })

    it('adds the year outside the current one', () => {
      expect(formatQuickPickDate('2020-05-05', 'date')).toBe('05.05.2020')
    })
  })

  describe("'date' variant, Slavic locales, other year", () => {
    it('Polish', () => {
      useDateLocale(pl, 'pl')
      expect(formatQuickPickDate('2020-05-05', 'date')).toBe('maj 5 2020')
    })

    it('Ukrainian', () => {
      useDateLocale(uk, 'uk')
      expect(formatQuickPickDate('2020-05-05', 'date')).toBe('трав. 5 2020')
    })
  })
})

describe('formatFullDate', () => {
  it('formats one date with its year in English', () => {
    expect(formatFullDate('2026-11-17')).toBe('Nov 17 2026')
  })

  it('formats numerically in eu style', () => {
    useNumberStyle('eu')
    expect(formatFullDate('2026-11-17')).toBe('17.11.2026')
  })

  it('localizes the month in Polish', () => {
    useDateLocale(pl, 'pl')
    expect(formatFullDate('2026-11-17')).toBe('17 lis 2026')
  })

  it('localizes the month in Ukrainian', () => {
    useDateLocale(uk, 'uk')
    expect(formatFullDate('2026-11-17')).toBe('17 листоп. 2026')
  })
})

describe('formatDayMonth', () => {
  it('formats the genitive day phrase in English', () => {
    expect(formatDayMonth('2026-11-17')).toBe('17 November')
  })

  it('formats the genitive day phrase in Polish', () => {
    useDateLocale(pl, 'pl')
    expect(formatDayMonth('2026-11-17')).toBe('17 listopada')
  })

  it('formats the genitive day phrase in Ukrainian', () => {
    useDateLocale(uk, 'uk')
    expect(formatDayMonth('2026-11-17')).toBe('17 листопада')
  })
})

describe('formatShortDate', () => {
  it('keeps the year off in the current year', () => {
    expect(formatShortDate('2026-10-25')).toBe('25 Oct')
  })

  it('localizes the abbreviated month in Polish', () => {
    useDateLocale(pl, 'pl')
    expect(formatShortDate('2026-10-25')).toBe('25 paź')
  })

  it('localizes the abbreviated month in Ukrainian', () => {
    useDateLocale(uk, 'uk')
    expect(formatShortDate('2026-10-25')).toBe('25 жовт.')
  })

  it('adds the year outside the current one', () => {
    expect(formatShortDate('2027-10-25')).toBe('25 Oct 2027')
  })
})

describe('formatWeekdayDate', () => {
  it('puts the abbreviated weekday first in English', () => {
    expect(formatWeekdayDate('2026-10-25')).toBe('Sun 25 Oct')
  })

  it('localizes weekday and month in Polish', () => {
    useDateLocale(pl, 'pl')
    expect(formatWeekdayDate('2026-10-25')).toBe('niedz. 25 paź')
  })

  it('localizes weekday and month in Ukrainian', () => {
    useDateLocale(uk, 'uk')
    expect(formatWeekdayDate('2026-10-25')).toBe('нед 25 жовт.')
  })

  it('adds the year outside the current one', () => {
    expect(formatWeekdayDate('2027-10-25')).toBe('Mon 25 Oct 2027')
  })
})
