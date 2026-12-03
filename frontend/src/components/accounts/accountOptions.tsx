import { useMemo } from 'react'
import type { Account } from '../../types'
import { useAccounts, useCurrentBalances, useMultiCurrency } from '../../hooks/useDomain'
import { balanceSecondary } from '../../utils/accountBalance'
import { NO_ACCOUNT } from '../../utils/accountSelect'
import { recordGlyph } from '../common/IconColorPicker'
import type { SelectOption } from '../common/Select'
import { ACCOUNT_KINDS } from './accountKinds'

/** Arguments for the shared account option list. */
export interface UseAccountOptionsArgs {
  /** Append the "No account" sentinel (NO_ACCOUNT) as the LAST option.
   *  Its label and hint arrive already translated from the caller's own
   *  namespace - this hook renders no text of its own. */
  includeNone?: boolean
  /** The sentinel option's label (the form's noAccount key). */
  noneLabel?: string
  /** The sentinel option's right-hand text: the hint explaining that a
   *  record kept without an account changes no balance. */
  noneHint?: string
  /** The form's currency: the default-flagged account holding it floats
   *  to the top of the list when one exists. Order only - the list is
   *  never filtered by it. */
  currency?: string
}

/** One account picker's option list, shared by the transaction, planned,
 *  recurring and transfer forms so every picker shows the same rows: the
 *  account's chosen icon (its kind icon when none is stored) leading, the
 *  plain name as the label, and the current balance from the shared
 *  current-balances query on the right in mono. The currency code joins
 *  the balance only while the workspace runs more than one currency - in
 *  a single-currency workspace the same code on every row is noise - and
 *  stands in for the balance while no report entry exists (an account
 *  left out of the totals, or the report not arrived yet). The rest of
 *  the rows keep the backend order (display_order, name).
 *
 *  Everything the caller picks from this list resolves through
 *  resolveAccountId and the NO_ACCOUNT sentinel (utils/accountSelect). */
export function useAccountOptions({
  includeNone = false,
  currency,
  noneLabel,
  noneHint,
}: UseAccountOptionsArgs = {}): { options: SelectOption<number>[] } {
  const { data: accounts = [] } = useAccounts(false)
  const balances = useCurrentBalances()
  const multiCurrency = useMultiCurrency()

  const options = useMemo(() => {
    const rows: SelectOption<number>[] = accounts.map((a: Account) => {
      const KindIcon = ACCOUNT_KINDS[a.type].icon
      return {
        value: a.id,
        label: a.name,
        leading: recordGlyph(a) ?? <KindIcon size={14} className="text-text-muted shrink-0" />,
        secondary:
          balanceSecondary(balances.get(a.id), multiCurrency) ??
          (multiCurrency ? a.currency_code : undefined),
      }
    })
    // The form currency's default account leads; a currency with no
    // default-flagged account (or no match at all) leaves the backend
    // order untouched.
    if (currency) {
      const code = currency.toUpperCase()
      const defaultIndex = accounts.findIndex(
        (a) => a.is_default_for_currency && a.currency_code.toUpperCase() === code,
      )
      if (defaultIndex > 0) {
        const defaultRow = rows[defaultIndex]
        rows.splice(defaultIndex, 1)
        rows.unshift(defaultRow)
      }
    }
    if (includeNone) {
      rows.push({ value: NO_ACCOUNT, label: noneLabel ?? '', secondary: noneHint })
    }
    return rows
  }, [accounts, balances, multiCurrency, currency, includeNone, noneLabel, noneHint])

  return { options }
}
