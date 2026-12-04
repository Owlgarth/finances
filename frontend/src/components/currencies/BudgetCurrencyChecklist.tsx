import { useId } from 'react'
import { Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { EnabledCurrencyRow } from '../../types'
import { currencyName } from '../../utils/currencyNames'
import { labelClass } from '../common/formStyles'

interface BudgetCurrencyChecklistProps {
  /** Ordered set of currency codes the budget plans in; index 0 is the
   *  currency the budget page opens on. */
  value: string[]
  /** Called with the full new order after a checkbox toggle or a
   *  make-first move. */
  onChange: (codes: string[]) => void
  /** The workspace's enabled-currency rows, straight from the domain hook.
   *  Rows render for the shown currencies plus any hidden one the budget
   *  already plans in - a budget keeps seeing a currency it uses even after
   *  that currency is hidden, so the set stays visible and editable.
   *  Hidden currencies outside the set are never offered. */
  currencies: EnabledCurrencyRow[]
  /** When set, an "Add another currency..." affordance renders under the
   *  list; activation opens the host's add-currencies sheet. Only passed
   *  for owners and admins (the manage-currencies gate is the caller's). */
  onAdd?: () => void
}

/** Checklist of the workspace's currencies a budget plans in. The checked
 *  rows lead in stored order - the checklist order IS the budget page's tab
 *  order - followed by the remaining shown currencies in enabled order. The
 *  first checked row is marked "Shown first"; every other checked row
 *  offers "Make first", which moves its code to the front of the set.
 *  Unchecking the last remaining checkbox is refused: a budget always plans
 *  in at least one currency (the backend rejects an empty set too). Zero
 *  useState/useEffect - structurally lint-quiet. */
export default function BudgetCurrencyChecklist({ value, onChange, currencies, onAdd }: BudgetCurrencyChecklistProps) {
  const { t } = useTranslation('budgets')
  const listLabelId = useId()
  // Checked codes first, in stored order. A configured code missing from the
  // enabled list (a removed custom currency) keeps its row with the bare
  // code as its name, so the stored set never loses a row silently.
  const checkedRows = value.map((code) => ({
    code,
    name: currencies.find((c) => c.code === code)?.name ?? code,
  }))
  const uncheckedRows = currencies
    .filter((c) => !c.is_hidden && !value.includes(c.code))
    .map((c) => ({ code: c.code, name: c.name }))
  const rows = [...checkedRows, ...uncheckedRows]

  const toggle = (code: string, checked: boolean) => {
    onChange(checked ? [...value, code] : value.filter((c) => c !== code))
  }
  // The checked rows' order is the stored order, so moving a code to the
  // front of the set is exactly what "Make first" means on the budget page.
  const makeFirst = (code: string) => onChange([code, ...value.filter((c) => c !== code)])

  return (
    <div>
      <p id={listLabelId} className={labelClass}>{t('checklist.label')}</p>
      <ul role="group" aria-labelledby={listLabelId} className="border border-border rounded-sm divide-y divide-border">
        {rows.map((row) => {
          const checked = value.includes(row.code)
          const isFirst = checked && value[0] === row.code
          return (
            <li key={row.code} className="flex items-center justify-between gap-2 px-3 py-2">
              <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={checked && value.length === 1}
                  onChange={(e) => toggle(row.code, e.target.checked)}
                  className="shrink-0"
                />
                <span className="font-mono text-sm text-text shrink-0">{row.code}</span>
                <span className="text-xs text-text-muted truncate">{currencyName(row.code, row.name)}</span>
              </label>
              {checked && !isFirst && (
                <button
                  type="button"
                  onClick={() => makeFirst(row.code)}
                  aria-label={t('checklist.makeFirstAria', { code: row.code })}
                  className="shrink-0 text-xs text-text-muted hover:text-text transition-colors touch-hit rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                >
                  {t('checklist.makeFirst')}
                </button>
              )}
              {checked && isFirst && (
                <span className="shrink-0 text-[9px] font-mono uppercase tracking-widest text-text-muted">
                  {t('checklist.shownFirst')}
                </span>
              )}
            </li>
          )
        })}
      </ul>
      <p className="mt-1 text-[11px] text-text-muted">{t('checklist.hint')}</p>
      {/* The add-in-place entry: enables a currency mid-form without the
          settings detour, then the host adds its code to the set. */}
      {onAdd && (
        <button
          type="button"
          onClick={onAdd}
          className="mt-2 inline-flex items-center gap-1 text-xs text-text-muted hover:text-text transition-colors touch-hit rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
        >
          <Plus size={13} aria-hidden="true" />
          {t('checklist.addCurrency')}
        </button>
      )}
    </div>
  )
}
