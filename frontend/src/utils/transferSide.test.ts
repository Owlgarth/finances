import { describe, expect, it } from 'vitest'
import { accountText, asksReceivedAmount, EMPTY_SIDE, missingSide, sidePayload } from './transferSide'

const own = { kind: 'own', toAccountId: 2, person: 'Mom' } as const
const sent = { kind: 'sent', toAccountId: 2, person: ' Mom ' } as const

describe('missingSide', () => {
  it('asks a transfer for both of its sides', () => {
    expect(missingSide('transfer', null, own)).toBe('from')
    expect(missingSide('transfer', 1, EMPTY_SIDE)).toBe('to')
    expect(missingSide('transfer', 2, own)).toBe('same')
    expect(missingSide('transfer', 1, { ...sent, person: ' ' })).toBe('person')
    expect(missingSide('transfer', 1, own)).toBeNull()
    expect(missingSide('transfer', 1, sent)).toBeNull()
  })

  it('asks nothing of the other types', () => {
    expect(missingSide('expense', null, EMPTY_SIDE)).toBeNull()
  })
})

describe('sidePayload', () => {
  it('sends only the chosen answer', () => {
    expect(sidePayload('transfer', own)).toEqual({ to_account_id: 2, counterparty: '' })
    expect(sidePayload('transfer', sent)).toEqual({ to_account_id: null, counterparty: 'Mom' })
    expect(sidePayload('income', sent)).toEqual({ to_account_id: null, counterparty: '' })
  })
})

describe('asksReceivedAmount', () => {
  const row = { type: 'transfer', currency_code: 'PLN', to_account_id: 2, to_account_name: 'Euros', counterparty: '' } as const
  it('is true only between two currencies', () => {
    expect(asksReceivedAmount({ ...row, to_currency_code: 'EUR' })).toBe(true)
    expect(asksReceivedAmount({ ...row, to_currency_code: 'PLN' })).toBe(false)
    expect(asksReceivedAmount({ ...row, to_account_id: null, to_currency_code: null })).toBe(false)
  })
})

describe('accountText', () => {
  it('names both ends of a transfer and one account otherwise', () => {
    expect(accountText({ account_name: 'Main', to_account_name: 'Savings' })).toBe('Main → Savings')
    expect(accountText({ account_name: 'Main', to_account_name: null })).toBe('Main')
    expect(accountText({ account_name: null })).toBeNull()
  })
})
