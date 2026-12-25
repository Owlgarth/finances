import { enUS } from 'date-fns/locale'
import { afterEach, describe, expect, it } from 'vitest'

import { configureFormatting } from './format'
import { editRow, emptyRow, hasInvalidNumber, itemFallbackName, quantityToInput, rowsToItems, splitBalance } from './transactionItems'

const row = (line_total: string, more: Partial<ReturnType<typeof emptyRow>> = {}) => ({ ...emptyRow(), line_total, ...more })

afterEach(() => configureFormatting({ language: 'en', dateLocale: enUS, numberStyle: 'en' }))

describe('splitBalance', () => {
  it('pins the documented examples', () => {
    expect(splitBalance([row('140'), row('30')], '189.99')).toEqual({ rest: 19.99, over: 0 })
    expect(splitBalance([row('0.1'), row('0.2')], '0.30')).toEqual({ rest: 0, over: 0 })
    expect(splitBalance([row('200')], '189.99')).toEqual({ rest: 0, over: 10.01 })
    expect(splitBalance([row('5')], '')).toBeNull()
  })

  it('counts quantity x unit price when the amount is empty', () => {
    expect(splitBalance([row('', { quantity: '2', unit_price: '3.50' })], '10')).toEqual({ rest: 3, over: 0 })
  })
})

describe('rowsToItems', () => {
  const nameOf = itemFallbackName([{ value: 3, label: 'Travel' }, { value: 5, label: 'Food' }], 5, 'Part')

  it('keeps a part with money and no name, named after its category', () => {
    const items = rowsToItems([row('12.50', { categoryId: 3 as never }), row('4'), row('')], nameOf)
    expect(items.map((i) => [i.name, i.line_total, i.category_id])).toEqual([['Travel', '12.50', 3], ['Food', '4', null]])
  })

  it('sends a typed decimal comma as a dot', () => {
    expect(rowsToItems([row('12,50')], nameOf)[0].line_total).toBe('12.50')
  })
})

describe('editRow', () => {
  it('fills the amount from quantity x unit price', () => {
    const priced = editRow(row(''), { unit_price: '3.50' })
    expect(priced.line_total).toBe('3.50')
    expect(editRow(priced, { quantity: '2' }).line_total).toBe('7.00')
  })

  it('leaves an amount that never matched the product', () => {
    expect(editRow(row('9.99', { unit_price: '5' }), { quantity: '3' }).line_total).toBe('9.99')
  })
})

describe('stored quantities', () => {
  it('survive a round trip in both number styles', () => {
    for (const numberStyle of ['en', 'eu'] as const) {
      configureFormatting({ language: 'en', dateLocale: enUS, numberStyle })
      for (const [wire, back] of [['0.782', '0.782'], ['2.000', '2'], ['10.500', '10.5'], ['100', '100']]) {
        const [item] = rowsToItems([row('1', { quantity: quantityToInput(wire) })], () => 'Part')
        expect(item.quantity).toBe(back)
      }
    }
  })
})

describe('hasInvalidNumber', () => {
  it('refuses text, negative amounts and a zero quantity', () => {
    expect(hasInvalidNumber(row('12x'))).toBe(true)
    expect(hasInvalidNumber(row('-5'))).toBe(true)
    expect(hasInvalidNumber(row('5', { quantity: '0' }))).toBe(true)
    expect(hasInvalidNumber(row('5', { quantity: '' }))).toBe(false)
  })
})
