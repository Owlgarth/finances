import { ArrowDown, ArrowUp } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import CurrencyPicker from './CurrencyPicker'
import type { CatalogCurrency } from '../../types'
import { currencyDisplayName } from '../../utils/currencies'
import { labelClass } from '../common/formStyles'

interface CurrencySetFieldProps {
  /** Ordered set of selected currency codes; index 0 = shown first. */
  value: string[]
  /** Called with the full new order after a picker toggle or an arrow move. */
  onChange: (codes: string[]) => void
  /** Row-1 marker naming what index 0 means at this call site. */
  primaryLabel: string
  /** Muted trigger text when the set is empty. */
  placeholder: string
  /** Helper line under the picker. */
  helperText: string
  /** Explicit options source: these flows run before an authenticated
   *  enabled-currencies query exists (no workspace yet), so the pickable
   *  list always comes in through this prop. */
  currencies: CatalogCurrency[]
}

// Next arrangement after moving the code at `idx` by `dir` (-1 up / +1 down).
// Returns the SAME array reference when the move would leave the range (the
// arrow buttons are disabled there anyway, so the setter is a cheap no-op).
// Swap logic mirrors the budget detail page's reorder idiom; the swap moves a
// code one position within the ordered list (the server-side order replaces
// the old localStorage persistence).
function moveCode(codes: string[], idx: number, dir: 1 | -1): string[] {
  const target = idx + dir
  if (target < 0 || target >= codes.length) return codes
  const next = [...codes]
  ;[next[idx], next[target]] = [next[target], next[idx]]
  return next
}

/**
 * Ordered currency-set field (the multi currency picker, helper line,
 * reordering list). Pre-workspace flows (register, workspace creation,
 * account reset) pass explicit options via `currencies` plus their own
 * primaryLabel/placeholder/helperText. `value` is the single
 * order-significant source of truth (index 0 = shown first): the picker
 * appends new picks at the end and removes deselections; only the arrow
 * list reorders. Zero useState/useEffect - structurally lint-quiet.
 */
export default function CurrencySetField({
  value,
  onChange,
  primaryLabel,
  placeholder,
  helperText,
  currencies,
}: CurrencySetFieldProps) {
  const { t } = useTranslation('settings')
  // The ordered list under the picker names each selected code like the
  // rows above it: in the UI language, the catalog name as the fallback.
  const displayName = (code: string) => {
    const c = currencies.find((entry) => entry.code === code)
    return c ? currencyDisplayName(c.code, c.name) : ''
  }

  return (
    <div>
      <label className={labelClass}>{t('currencySet.label')}</label>
      {/* Search is always on in the picker, even for short option lists: a
          workspace with fewer enabled currencies must keep type-to-narrow
          (typing "zl" must still reach PLN). */}
      <CurrencyPicker
        mode="multi"
        values={value}
        onChange={onChange}
        currencies={currencies}
        primaryCode={value[0]}
        placeholder={placeholder}
        aria-label={t('currencySet.ariaLabel')}
        className="w-full"
      />
      <p className="mt-1 text-[11px] text-text-muted">{helperText}</p>
      {value.length > 0 && (
        <ul className="mt-2 border border-border rounded-sm divide-y divide-border">
          {value.map((code, idx) => (
            <li key={code} className="flex items-center justify-between px-3 py-2">
              <span className="text-sm text-text">
                <span className="font-mono">{code}</span>
                <span className="ml-2 text-xs text-text-muted">
                  {displayName(code)}
                </span>
                {idx === 0 && (
                  <span className="ml-2 text-[9px] font-mono uppercase tracking-widest text-text-muted">{primaryLabel}</span>
                )}
              </span>
              <span className="flex items-center gap-2">
                {/* Real padded hit areas, never the shared hit-area utility:
                     the arrows are adjacent buttons whose expanded hit areas
                     would overlap. The 44px floor fits inside the py-2 row
                     via -my-2. */}
                <button
                  type="button"
                  onClick={() => onChange(moveCode(value, idx, -1))}
                  disabled={idx === 0}
                  aria-label={t('currencies.moveUp', { code })}
                  className="p-1.5 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] pointer-coarse:-my-2 flex items-center justify-center rounded-sm text-text-muted hover:bg-surface-hover hover:text-text disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                >
                  <ArrowUp size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => onChange(moveCode(value, idx, 1))}
                  disabled={idx === value.length - 1}
                  aria-label={t('currencies.moveDown', { code })}
                  className="p-1.5 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] pointer-coarse:-my-2 flex items-center justify-center rounded-sm text-text-muted hover:bg-surface-hover hover:text-text disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                >
                  <ArrowDown size={13} />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
