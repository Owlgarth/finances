import type { ReactNode } from 'react'
import type { AccountBalanceRow } from '../types'
import { formatAmount } from './format'

/** The value shown on the right of an account's name in an account picker:
 *  its current balance. The currency code is appended only while the
 *  workspace has more than one currency - in a single-currency workspace the
 *  same code on every row is noise. No entry (the report has not arrived, or
 *  the account is archived and so not in the report) yields no value rather
 *  than a placeholder. A negative balance is the one tone change: a debt
 *  reads as a warning, while zero and positive balances keep the row's muted
 *  register. The sign test reads the raw Decimal string - formatAmount writes
 *  the minus prefix itself. */
export function balanceSecondary(entry: AccountBalanceRow | undefined, multiCurrency: boolean): ReactNode | undefined {
  if (!entry) return undefined
  const text = formatAmount(entry.balance, multiCurrency ? entry.currency_code : undefined)
  return entry.balance.startsWith('-') ? <span className="text-negative-text">{text}</span> : text
}
