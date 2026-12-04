import { useState } from 'react'
import { likeliestCurrency } from '../utils/regionCurrency'
import type { CurrencyRef } from '../utils/currencyNames'

/** A main-currency field value: the main code plus the extra codes in the
 *  order their chips were tapped. Hosts serialize [main, ...extras] into
 *  the existing currency_codes payload field - index 0 stays the main
 *  currency everywhere downstream. */
export interface MainCurrencyFieldValue {
  main: string
  extras: string[]
}

/** Standing main until the source list produces a likelier one: the
 *  backend's own default primary. Keeping the value non-empty from the
 *  first render is what makes "submit without a main currency"
 *  unreachable, including while the list request is in flight or failed. */
const DEFAULT_MAIN = 'PLN'

/**
 * State for one MainCurrencyField host (register, workspace creation,
 * account reset). Seeds the standing default immediately, then upgrades to
 * the likeliest suggestion over the caller's list once it holds one - so a
 * pl-PL browser lands on PLN checked and a uk-UA one on UAH, without a
 * flash of the wrong pick. The upgrade is a render-adjust (a latch checked
 * during render, never an effect) and consults a user-picked guard it never
 * writes: `change` runs only from user seams, so once the user picked a
 * main or toggled chips, no later suggestion can overwrite their set.
 */
export function useMainCurrency(currencies: Array<CurrencyRef & { is_custom?: boolean }>) {
  const [value, setValue] = useState<MainCurrencyFieldValue>({ main: DEFAULT_MAIN, extras: [] })
  const [userPicked, setUserPicked] = useState(false)
  // Seed/upgrade latch: fires only while the user has not touched the
  // field, and each write lands on a value that disproves the guard (the
  // likeliest equals the value afterwards), so it is StrictMode-idempotent.
  const likeliest = likeliestCurrency(currencies)
  if (!userPicked && likeliest !== null && likeliest !== value.main) {
    setValue({ main: likeliest, extras: [] })
  }
  // User-action seam only - the render-adjust above never writes this.
  const change = (next: MainCurrencyFieldValue) => {
    setUserPicked(true)
    setValue(next)
  }
  return { value, change }
}
