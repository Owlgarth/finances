import { describe, expect, it } from 'vitest'
import { elapsedShare, evenPaceAmount, isAheadOfPace } from './budgetPace'

// The "Worked examples" docblocks in utils/budgetPace.ts are the contract:
// every example line is pinned here as a test, so a pace change that breaks a
// documented behavior fails the suite instead of passing review by hand. All
// examples pass `today` explicitly, so no test depends on the real clock.

const NOV = { start_date: '2026-11-01', end_date: '2026-11-30' }

describe('elapsedShare', () => {
  it('counts the days from the start through today, both included', () => {
    expect(elapsedShare(NOV, '2026-11-16')).toBe(16 / 30)
  })

  it('is 1/N on the first day', () => {
    expect(elapsedShare(NOV, '2026-11-01')).toBe(1 / 30)
  })

  it('is 1 on the last day', () => {
    expect(elapsedShare(NOV, '2026-11-30')).toBe(1)
  })

  it('is null before the period', () => {
    expect(elapsedShare(NOV, '2026-10-31')).toBe(null)
  })

  it('is null after the period', () => {
    expect(elapsedShare(NOV, '2026-12-01')).toBe(null)
  })

  it('counts the leap day', () => {
    expect(elapsedShare({ start_date: '2028-02-01', end_date: '2028-03-01' }, '2028-02-29')).toBe(
      29 / 30,
    )
  })
})

describe('isAheadOfPace', () => {
  it('is more than five points past the tick', () => {
    expect(isAheadOfPace('60.00', '100.00', 16 / 30)).toBe(true)
  })

  it('is inside the five-point band', () => {
    expect(isAheadOfPace('58.00', '100.00', 16 / 30)).toBe(false)
  })

  it('exactly five points past is not more', () => {
    expect(isAheadOfPace('59.00', '100.00', 0.54)).toBe(false)
  })

  it('no tick: never ahead', () => {
    expect(isAheadOfPace('60.00', '100.00', null)).toBe(false)
  })

  it('no plan: no pace to run ahead of', () => {
    expect(isAheadOfPace('50.00', '0.00', 0.5)).toBe(false)
  })

  it('over 105% is still ahead on the last day', () => {
    expect(isAheadOfPace('110.00', '100.00', 1)).toBe(true)
  })
})

describe('evenPaceAmount', () => {
  it('prorates the plan by day/days', () => {
    expect(evenPaceAmount('300.00', 17, 30)).toBe('170.00')
  })

  it('prorates the first day', () => {
    expect(evenPaceAmount('300.00', 1, 30)).toBe('10.00')
  })

  it('is the full plan on the last day', () => {
    expect(evenPaceAmount('300.00', 30, 30)).toBe('300.00')
  })

  it('no plan: no pace figure', () => {
    expect(evenPaceAmount('0.00', 17, 30)).toBe('0.00')
  })
})
