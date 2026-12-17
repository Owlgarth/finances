// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'

import { renderWithProviders } from '../../test/testUtils'
import type { Row } from '../transactions/TransactionItemsList'
import ReceiptItems from './ReceiptItems'

const ROWS: Row[] = [
  { id: 'row-1', name: 'Coffee', quantity: '2', unit_price: '3.50', line_total: '7.00', categoryId: null },
]

function renderItems(total: string) {
  return renderWithProviders(
    <ReceiptItems
      rows={ROWS}
      onChange={() => {}}
      total={total}
      currencyCode={null}
      categoryOptions={[]}
      transactionCategoryId={null}
    />,
  )
}

describe('ReceiptItems', () => {
  it('rides the short-fall amount on a mono tabular span in the warning sentence', () => {
    renderItems('10.00')
    const amount = screen.getByText('3.00')
    expect(amount.className).toContain('font-mono')
    expect(amount.className).toContain('tabular-nums')
    expect(amount.closest('p')?.className).toContain('text-warning-text')
  })

  it('rides the over-total amount on a mono tabular span in the warning sentence', () => {
    renderItems('5.00')
    const amount = screen.getByText('2.00')
    expect(amount.className).toContain('font-mono')
    expect(amount.className).toContain('tabular-nums')
    expect(amount.closest('p')?.className).toContain('text-warning-text')
  })
})
