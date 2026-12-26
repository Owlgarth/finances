// @vitest-environment happy-dom
import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '../../test/testUtils'
import { toIsoDate, todayIsoDate } from '../../utils/dates'
import DateQuickPick from '../common/DateQuickPick'
import FutureBadge from '../common/FutureBadge'
import ReservedNote from './ReservedNote'

vi.mock('../DatePicker', () => ({ default: () => null }))

const inDays = (days: number) => {
  const day = new Date()
  day.setDate(day.getDate() + days)
  return toIsoDate(day)
}

describe('money of records dated in the future', () => {
  it('says what is reserved and what is left', () => {
    renderWithProviders(<ReservedNote balance="1000.00" reserved="200.00" incoming="0.00" />)
    expect(screen.getByTitle(/Dated in the future/).textContent).toBe('200.00 reserved ·800.00 available')
  })

  it('goes below zero when more is reserved than there is', () => {
    renderWithProviders(<ReservedNote balance="50.00" reserved="80.00" />)
    expect(screen.getByText('-30.00 available')).toBeTruthy()
  })

  it('shows money to come without calling it available', () => {
    renderWithProviders(<ReservedNote balance="10.00" reserved="0.00" incoming="500.00" />)
    expect(screen.getByTitle(/Dated in the future/).textContent).toBe('500.00 expected')
  })

  it('stays out while nothing is reserved', () => {
    renderWithProviders(<ReservedNote balance="10.00" reserved="0.00" incoming="0.00" />)
    expect(screen.queryByTitle(/Dated in the future/)).toBeNull()
  })

  it('marks only records dated after today', () => {
    renderWithProviders(<><FutureBadge date={todayIsoDate()} /><FutureBadge date={inDays(1)} /><FutureBadge date={inDays(2)} incoming /></>)
    expect(screen.getAllByTitle(/Dated in the future/).map((badge) => badge.textContent)).toEqual(['Reserved', 'Expected'])
  })

  it('explains a future date next to the date field', () => {
    renderWithProviders(
      <>
        <DateQuickPick value={todayIsoDate()} onChange={() => {}} />
        <DateQuickPick value={inDays(3)} onChange={() => {}} />
      </>,
    )
    expect(screen.getAllByRole('status')).toHaveLength(1)
  })
})
