import { differenceInCalendarDays, parseISO } from 'date-fns'
import type { TFunction } from 'i18next'
import type { AppNotification } from '../types'
import { formatAmount, formatShortDate } from './format'

/** What a notification says about its subject, counted from today: a row made
 *  three days ahead reads "Due tomorrow" once only one day is left. */
export function notificationText(
  item: AppNotification,
  t: TFunction<'notifications', undefined>,
  today = new Date(),
): string {
  const days = differenceInCalendarDays(parseISO(item.event_date), today)
  if (item.kind === 'budget_limit') {
    return t('text.budgetLimit', {
      percent: item.percent,
      spent: formatAmount(item.amount, item.currency_code),
      planned: formatAmount(item.planned_amount ?? '0', item.currency_code),
    })
  }
  if (item.kind === 'low_balance') {
    return t('text.lowBalance', {
      amount: formatAmount(item.amount, item.currency_code),
      date: formatShortDate(item.event_date),
    })
  }
  const income = item.planned_type === 'income'
  if (days < 0) return t(income ? 'text.incomeLate' : 'text.overdue', { count: -days })
  if (days === 0) return t(income ? 'text.incomeToday' : 'text.dueToday')
  if (days === 1) return t(income ? 'text.incomeTomorrow' : 'text.dueTomorrow')
  return t(income ? 'text.incomeIn' : 'text.dueIn', { count: days })
}

/** The page that holds what the notification is about. */
export function notificationPath(item: AppNotification): string {
  if (item.planned_id) return `/planned/${item.planned_id}`
  if (item.budget_id) return `/budgets/${item.budget_id}`
  return `/accounts/${item.account_id}`
}

/** "3 days before", "2 hours after", "80%": one configured moment in words. */
export function stepText(unit: string, step: number, t: TFunction<'notifications', undefined>): string {
  if (unit === 'percent') return `${step}%`
  if (step === 0) return t('step.onTheDay')
  const inDays = step % 24 === 0
  const count = inDays ? step / 24 : step
  if (unit === 'hours_after') return t(inDays ? 'step.daysAfter' : 'step.hoursAfter', { count })
  return t(inDays ? 'step.daysBefore' : 'step.hoursBefore', { count })
}
