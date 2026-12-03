import { CreditCard, Landmark, PiggyBank, Wallet, type LucideIcon } from 'lucide-react'
import type { Account, AccountType } from '../../types'

/** One account kind: what an account-form option card shows and what
 *  account-listing surfaces label. Icons are component references; render
 *  bodies that draw one read `ACCOUNT_KINDS[type].icon` as a member
 *  expression, never through the kindIcon() helper (the call form into a
 *  capitalized const reads as a component created during render to the
 *  compiler lint). */
export interface AccountKind {
  value: AccountType
  icon: LucideIcon
  /** Catalog key of the kind's name (accounts namespace). */
  labelKey:
    | 'kindLabels.bank'
    | 'kindLabels.savings'
    | 'kindLabels.cash'
    | 'kindLabels.card'
    | 'kindLabels.other'
  /** Catalog key of the kind's one-line hint (accounts namespace). */
  hintKey:
    | 'kindHints.bank'
    | 'kindHints.savings'
    | 'kindHints.cash'
    | 'kindHints.card'
    | 'kindHints.other'
}

/** The five kinds keyed by the AccountType wire value. Cash and Other
 *  deliberately share the Wallet glyph. */
export const ACCOUNT_KINDS: Record<AccountType, AccountKind> = {
  bank: { value: 'bank', icon: Landmark, labelKey: 'kindLabels.bank', hintKey: 'kindHints.bank' },
  savings: { value: 'savings', icon: PiggyBank, labelKey: 'kindLabels.savings', hintKey: 'kindHints.savings' },
  cash: { value: 'cash', icon: Wallet, labelKey: 'kindLabels.cash', hintKey: 'kindHints.cash' },
  card: { value: 'card', icon: CreditCard, labelKey: 'kindLabels.card', hintKey: 'kindHints.card' },
  other: { value: 'other', icon: Wallet, labelKey: 'kindLabels.other', hintKey: 'kindHints.other' },
}

/** Kind order for option cards and pickers. */
export const ACCOUNT_KIND_LIST: readonly AccountKind[] = [
  ACCOUNT_KINDS.bank,
  ACCOUNT_KINDS.savings,
  ACCOUNT_KINDS.cash,
  ACCOUNT_KINDS.card,
  ACCOUNT_KINDS.other,
]

/** A kind's icon component by account. For non-render consumers only -
 *  render bodies inline the ACCOUNT_KINDS[type].icon member expression
 *  instead of calling this. A stored custom icon (the account's own
 *  appearance pick) always wins: callers layer their recordGlyph() result
 *  first and fall back to the kind icon only when none is stored. */
export function kindIcon(account: Pick<Account, 'type'>): LucideIcon {
  return ACCOUNT_KINDS[account.type].icon
}
