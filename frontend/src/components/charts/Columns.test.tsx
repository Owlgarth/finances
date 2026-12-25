// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen } from '@testing-library/react'

import { renderWithProviders } from '../../test/testUtils'
import type { BudgetHistoryPeriod, Cadence } from '../../types'
import Columns, { withMonthGaps } from './Columns'

function makePeriod(id: number, startDate: string, endDate: string): BudgetHistoryPeriod {
  return { id, name: startDate, start_date: startDate, end_date: endDate, totals: { USD: { planned: '10.00', actual: '5.00' } } }
}

const KINDS = (columns: Array<{ kind: string; month?: string }>) =>
  columns.map((c) => (c.kind === 'gap' ? `gap ${c.month}` : 'period'))

describe('withMonthGaps', () => {
  it('fills a monthly budget\u2019s missing month with one gap column, oldest first', () => {
    const { columns, newestHiddenMonth } = withMonthGaps(
      [makePeriod(1, '2026-08-01', '2026-08-31'), makePeriod(2, '2026-09-01', '2026-09-30'), makePeriod(3, '2026-11-01', '2026-11-30')],
      'monthly',
    )
    expect(KINDS(columns)).toEqual(['period', 'period', 'gap 2026-10-01', 'period'])
    expect(newestHiddenMonth).toBeNull()
  })

  it('spans a year boundary month by month', () => {
    const { columns } = withMonthGaps(
      [makePeriod(1, '2026-11-01', '2026-11-30'), makePeriod(2, '2027-02-01', '2027-02-28')],
      'monthly',
    )
    expect(KINDS(columns)).toEqual(['period', 'gap 2026-12-01', 'gap 2027-01-01', 'period'])
  })

  it('keeps only the newest shared cap of columns and names the newest cut month', () => {
    // Six periods spread over ten calendar months: the full monthly build
    // is ten columns, the default cap keeps the newest eight.
    const periods = [
      makePeriod(1, '2026-02-01', '2026-02-28'),
      makePeriod(2, '2026-05-01', '2026-05-31'),
      makePeriod(3, '2026-07-01', '2026-07-31'),
      makePeriod(4, '2026-08-01', '2026-08-31'),
      makePeriod(5, '2026-10-01', '2026-10-31'),
      makePeriod(6, '2026-11-01', '2026-11-30'),
    ]
    const { columns, newestHiddenMonth } = withMonthGaps(periods, 'monthly')
    expect(columns).toHaveLength(8)
    expect(newestHiddenMonth).toBe('2026-03-01')
    expect(KINDS(columns)[0]).toBe('gap 2026-04-01')
    expect(KINDS(columns).at(-1)).toBe('period')
  })

  it('honors a narrower cap and names the newest hidden month across gaps and periods', () => {
    const { columns, newestHiddenMonth } = withMonthGaps(
      [makePeriod(1, '2026-08-01', '2026-08-31'), makePeriod(2, '2026-09-01', '2026-09-30'), makePeriod(3, '2026-11-01', '2026-11-30')],
      'monthly',
      2,
    )
    expect(KINDS(columns)).toEqual(['gap 2026-10-01', 'period'])
    expect(newestHiddenMonth).toBe('2026-09-01')
  })

  it('draws weekly, custom and unknown cadences as their periods, with no gaps', () => {
    const periods = [makePeriod(1, '2026-01-05', '2026-01-11'), makePeriod(2, '2026-01-12', '2026-01-18')]
    for (const cadence of ['weeks', 'custom', undefined] as Array<Cadence | undefined>) {
      const { columns, newestHiddenMonth } = withMonthGaps(periods, cadence)
      expect(KINDS(columns)).toEqual(['period', 'period'])
      expect(newestHiddenMonth).toBeNull()
    }
  })

  it('answers empty for an empty history', () => {
    expect(withMonthGaps([], 'monthly')).toEqual({ columns: [], newestHiddenMonth: null })
  })
})

// happy-dom's ResizeObserver never delivers observations for this
// un-rendered tree, and a real width of 0 would floor the cap to a single
// column - the stub keeps the delivery under the test's control instead.
class ObserverStub {
  static last: ObserverStub | null = null
  private callback: ResizeObserverCallback
  el: Element | null = null

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    ObserverStub.last = this
  }

  observe(el: Element) {
    this.el = el
  }

  unobserve() {}
  disconnect() {}

  fire() {
    this.callback([], this as unknown as ResizeObserver)
  }
}

const SIX_MONTHLY_PERIODS = [
  makePeriod(1, '2026-02-01', '2026-02-28'),
  makePeriod(2, '2026-05-01', '2026-05-31'),
  makePeriod(3, '2026-07-01', '2026-07-31'),
  makePeriod(4, '2026-08-01', '2026-08-31'),
  makePeriod(5, '2026-10-01', '2026-10-31'),
  makePeriod(6, '2026-11-01', '2026-11-30'),
]

describe('Columns plot-width cap', () => {
  beforeEach(() => {
    ObserverStub.last = null
    vi.stubGlobal('ResizeObserver', ObserverStub)
    // The label track carries a year only outside the current year, so the
    // clock pins the labels' shape.
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-15T12:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  function renderColumns() {
    return renderWithProviders(
      <Columns
        periods={SIX_MONTHLY_PERIODS}
        currency="USD"
        currentPeriodId={null}
        cadence="monthly"
        loading={false}
        hidden={new Set()}
      />,
    )
  }

  it('keeps the shared column cap until a measurement lands', () => {
    renderColumns()
    // Ten monthly columns built, newest eight kept: Feb and Mar are cut and
    // the caption names the newest hidden month.
    for (const label of ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov']) {
      expect(screen.getByText(label)).toBeTruthy()
    }
    expect(screen.queryByText('Feb')).toBeNull()
    expect(screen.queryByText('Mar')).toBeNull()
    const caption = screen.getByText(/Not shown:/)
    expect(caption.textContent).toContain('March 2026')
    // Three gap slots inside the shown window (Apr, Jun, Sep).
    expect(screen.getAllByRole('img')).toHaveLength(3)
  })

  it('shrinks the column count to whatever fits a narrow measured plot', () => {
    renderColumns()
    const observer = ObserverStub.last
    expect(observer?.el).not.toBeNull()
    act(() => {
      Object.defineProperty(observer!.el, 'clientWidth', { configurable: true, value: 100 })
      observer!.fire()
    })
    // Two label tracks of 44px minimum fit 100px, so only the newest two
    // columns stay and the caption moves to the newly cut month.
    expect(screen.getByText('Oct')).toBeTruthy()
    expect(screen.getByText('Nov')).toBeTruthy()
    for (const gone of ['Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep']) {
      expect(screen.queryByText(gone)).toBeNull()
    }
    expect(screen.getByText(/Not shown:/).textContent).toContain('September 2026')
    expect(screen.queryAllByRole('img')).toHaveLength(0)
  })

  it('never drops below one column on a plot narrower than a single label track', () => {
    renderColumns()
    const observer = ObserverStub.last
    act(() => {
      Object.defineProperty(observer!.el, 'clientWidth', { configurable: true, value: 0 })
      observer!.fire()
    })
    expect(screen.getByText('Nov')).toBeTruthy()
    expect(screen.queryByText('Oct')).toBeNull()
  })
})
