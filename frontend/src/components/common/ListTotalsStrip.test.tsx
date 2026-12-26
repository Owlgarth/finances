// @vitest-environment happy-dom
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderWithProviders } from '../../test/testUtils'
import ListTotalsStrip from './ListTotalsStrip'

const strip = (totals: string[], leftOut: number) =>
  renderWithProviders(
    <ListTotalsStrip
      caption="Totals - 3 transactions"
      items={totals.map((total) => ({ group: 'expense', currency: 'PLN', total }))}
      groupLabel={() => 'Expense'}
      tone={() => 'negative'}
      leftOut={leftOut}
      isLoading={false}
    />,
  )

describe('ListTotalsStrip', () => {
  it('says how many rows are not counted', () => {
    strip(['20.00'], 2)
    expect(screen.getByText('20.00 PLN')).toBeTruthy()
    expect(screen.getByText('Not counted: 2 from accounts left out of totals')).toBeTruthy()
  })

  it('explains a list where nothing is counted', () => {
    strip([], 1)
    expect(screen.getByText('Not counted: 1 from accounts left out of totals')).toBeTruthy()
  })

  it('stays quiet without such rows', () => {
    strip(['20.00'], 0)
    expect(screen.queryByText(/Not counted/)).toBeNull()
  })
})
