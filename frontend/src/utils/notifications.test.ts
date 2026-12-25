// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import i18next from 'i18next'
import '../i18n'
import type { AppNotification } from '../types'
import { notificationPath, notificationText, stepText } from './notifications'

const t = i18next.getFixedT('en', 'notifications')
const TODAY = new Date(2026, 6, 10, 15)

const planned: AppNotification = {
  id: 1, kind: 'payment_due', workspace_id: 1, workspace_name: 'Home', event_date: '2026-07-10', is_read: false,
  created_at: '2026-07-07T09:00:00Z', name: 'Rent', amount: '2500.00', currency_code: 'PLN', planned_type: 'expense',
  planned_id: 7, account_id: null, budget_id: null, percent: null, planned_amount: null,
}

describe('notificationText', () => {
  it.each([
    ['2026-07-13', 'expense', 'Due in 3 days'],
    ['2026-07-11', 'expense', 'Due tomorrow'],
    ['2026-07-10', 'expense', 'Due today'],
    ['2026-07-09', 'expense', '1 day late'],
    ['2026-07-11', 'income', 'Expected tomorrow'],
    ['2026-07-08', 'income', 'Expected 2 days ago'],
  ] as const)('counts %s (%s) from today', (event_date, planned_type, expected) => {
    expect(notificationText({ ...planned, event_date, planned_type }, t, TODAY)).toBe(expected)
  })

  it('says how much of a plan is spent', () => {
    const item: AppNotification = {
      ...planned, kind: 'budget_limit', planned_id: null, budget_id: 3, amount: '450.00', planned_amount: '500.00', percent: 90,
    }
    const text = notificationText(item, t, TODAY)
    expect(text).toContain('90% of the plan is spent')
    expect(text).toContain('450.00')
    expect(notificationPath(item)).toBe('/budgets/3')
  })
})

describe('stepText', () => {
  it.each([
    ['hours_before', 72, '3 days before'],
    ['hours_before', 24, '1 day before'],
    ['hours_before', 30, '30 hours before'],
    ['hours_before', 0, 'On the day'],
    ['hours_after', 168, '7 days after'],
    ['hours_after', 1, '1 hour after'],
    ['percent', 80, '80%'],
  ])('%s %i reads "%s"', (unit, step, expected) => {
    expect(stepText(unit, step, t)).toBe(expected)
  })
})
