import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, Eye, EyeOff, MoreHorizontal, Plus, Star, Trash2 } from 'lucide-react'
import ActionSheet, { type ActionSheetAction } from '../common/ActionSheet'
import OverflowMenu, { OVERFLOW_TRIGGER_CLASS } from '../common/OverflowMenu'
import AddCurrenciesSheet from './AddCurrenciesSheet'
import CurrencyRemoveSheet from './CurrencyRemoveSheet'
import { currenciesApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import type { CurrencyUsage, EnabledCurrencyRow } from '../../types'
import { useEnabledCurrencies } from '../../hooks/useDomain'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { currencyName } from '../../utils/currencyNames'
import { getApiErrorMessage } from '../../utils/errors'
import { secondaryButtonClass } from '../common/formStyles'

// Keep-in-sync twin of the usage-line builder in CurrencyRemoveSheet: the
// same phrase keys over the same counts, translated by each file's own t().
// A third consumer is the trigger to extract into a shared module.
// `as const` keeps each key a literal, so the typed t() resolves the
// key union statically.
function usagePhrases(usage: CurrencyUsage) {
  const all = [
    { key: 'currencies.usageAccounts', count: usage.accounts },
    { key: 'currencies.usageCategoryBudgets', count: usage.category_budgets },
    { key: 'currencies.usageBudgets', count: usage.budgets.length },
    { key: 'currencies.usagePlanned', count: usage.planned_transactions },
    { key: 'currencies.usageTransactions', count: usage.transactions },
    { key: 'currencies.usageRules', count: usage.recurring_rules },
  ] as const
  return all.filter((p) => p.count > 0)
}

// Next arrangement after moving the code at `idx` by `dir` (-1 up / +1 down).
// Returns the SAME array reference when the move would leave the range (the
// menu items are disabled there anyway, so the mutation is a cheap no-op).
// The swap moves a code one position within the ordered list, mirroring the
// budget detail page's reorder idiom; a single consumer does not justify a
// shared module, a second one would.
function moveCode(codes: string[], idx: number, dir: 1 | -1): string[] {
  const target = idx + dir
  if (target < 0 || target >= codes.length) return codes
  const next = [...codes]
  ;[next[idx], next[target]] = [next[target], next[idx]]
  return next
}

// Next arrangement after promoting the code at `idx` to the head (the first
// entry is the workspace's main currency).
function moveToMain(codes: string[], idx: number): string[] {
  return [codes[idx], ...codes.filter((_, i) => i !== idx)]
}

// State chips on a row (Main / Hidden / Custom). The original custom chip's
// styling, plus shrink-0 so the code-and-name span can truncate without
// squeezing them.
const chipClass =
  'inline-flex shrink-0 px-2 py-0.5 border border-border rounded-sm font-mono text-[10px] font-medium uppercase tracking-wider bg-surface text-text-muted select-none'

/** Enabled-currency management for the workspace settings panel: one row
 *  per enabled currency (code, local name, symbol, state chips, a usage
 *  line) with ONE menu per row - make main, move up/down, hide or show,
 *  remove - plus an add-currencies sheet. The panel mount-gates this on
 *  canManageCurrencies. The add and remove flows live in their own sheets;
 *  this component owns the reorder and hide mutations. */
export default function CurrenciesSettingsSection() {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('settings')
  const queryClient = useQueryClient()
  const isTouch = useIsTouch()
  const { data: enabled = [] } = useEnabledCurrencies()

  // The row menu's target, latched at click time (the list can refetch
  // under an open sheet), plus the two flows a menu action can open.
  const [menuCode, setMenuCode] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [removeCode, setRemoveCode] = useState<string | null>(null)

  // Reorder swaps adjacent rows or promotes to the head; the optimistic
  // cache write in onMutate is the whole feedback - no success toast
  // (three rapid clicks must not stack toasts; a deliberate exception to
  // this section's toast habit). The settled invalidation refetches the
  // list rather than trusting the PUT body: its rows carry no usage or
  // hidden flag, and promoting a hidden currency clears that flag
  // server-side, so only the refetch shows the corrected chips.
  const reorderMutation = useMutation({
    mutationFn: (codes: string[]) => currenciesApi.reorder(codes),
    onMutate: (codes) => {
      // onMutate runs synchronously in the click tick, so the row move
      // renders immediately. Codes derive from the rendered list, so every
      // lookup hits; the filter keeps the cached entry's type honest.
      const reordered = codes.map((code) => enabled.find((c) => c.code === code))
      queryClient.setQueryData<EnabledCurrencyRow[]>(
        wsKey(workspace?.id, ['enabled-currencies']),
        reordered.filter((c): c is EnabledCurrencyRow => c !== undefined),
      )
      return { previous: enabled }
    },
    onError: (error, _codes, context) => {
      // Snap the rows back to the pre-click arrangement, then say why.
      if (context?.previous) {
        queryClient.setQueryData<EnabledCurrencyRow[]>(wsKey(workspace?.id, ['enabled-currencies']), context.previous)
      }
      toast.error(getApiErrorMessage(error, t('currencies.reorderFailed')))
    },
    onSettled: () => {
      // A reorder changes neither the enabled set nor the catalog - only
      // the list refetches, reconciling the optimistic write with the
      // stored server order (usage lines, hidden chips included).
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['enabled-currencies']) })
    },
  })

  // Hiding changes only what pickers offer for new records - set- and
  // order-preserving, so the narrower invalidation (list only) applies.
  // The row's hidden chip is the whole feedback - no success toast.
  const hideMutation = useMutation({
    mutationFn: (input: { code: string; isHidden: boolean }) =>
      currenciesApi.setHidden(input.code, input.isHidden),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['enabled-currencies']) })
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('currencies.hideFailed'))),
  })

  const handleMove = (idx: number, dir: 1 | -1) => {
    reorderMutation.mutate(moveCode(enabled.map((c) => c.code), idx, dir))
  }

  const handleMakeMain = (idx: number) => {
    reorderMutation.mutate(moveToMain(enabled.map((c) => c.code), idx))
  }

  const menuIdx = menuCode ? enabled.findIndex((c) => c.code === menuCode) : -1
  const menuRow = menuIdx >= 0 ? enabled[menuIdx] : null

  // One action set for both menu hosts (the anchored OverflowMenu on fine
  // pointers, the ActionSheet on touch). Move targets disable at the list
  // ends, and all reorder items disable while a reorder is in flight so
  // rapid picks cannot interleave moves.
  const menuActions = (row: EnabledCurrencyRow, idx: number): ActionSheetAction[] => [
    {
      label: t('currencies.menuMakeMain'),
      icon: Star,
      disabled: idx === 0 || reorderMutation.isPending,
      onSelect: () => handleMakeMain(idx),
    },
    {
      label: t('currencies.menuMoveUp'),
      icon: ArrowUp,
      disabled: idx === 0 || reorderMutation.isPending,
      onSelect: () => handleMove(idx, -1),
    },
    {
      label: t('currencies.menuMoveDown'),
      icon: ArrowDown,
      disabled: idx === enabled.length - 1 || reorderMutation.isPending,
      onSelect: () => handleMove(idx, 1),
    },
    {
      label: row.is_hidden ? t('currencies.menuShow') : t('currencies.menuHide'),
      icon: row.is_hidden ? Eye : EyeOff,
      // The main currency cannot hide (rejected server-side); keep the
      // item out of reach instead of relaying the error.
      disabled: (idx === 0 && !row.is_hidden) || hideMutation.isPending,
      onSelect: () => hideMutation.mutate({ code: row.code, isHidden: !row.is_hidden }),
    },
    {
      label: t('currencies.menuRemove'),
      icon: Trash2,
      destructive: true,
      onSelect: () => setRemoveCode(row.code),
    },
  ]

  // One visible menu trigger per row: fine pointers open the anchored
  // OverflowMenu, touch opens the section's ActionSheet.
  const menuTrigger = (row: EnabledCurrencyRow, idx: number) =>
    isTouch ? (
      <button
        type="button"
        onClick={() => setMenuCode(row.code)}
        aria-label={t('currencies.rowMenuAria', { code: row.code })}
        className={OVERFLOW_TRIGGER_CLASS}
      >
        <MoreHorizontal size={16} strokeWidth={1.5} aria-hidden="true" />
      </button>
    ) : (
      <OverflowMenu label={t('currencies.rowMenuAria', { code: row.code })} actions={menuActions(row, idx)} />
    )

  return (
    <div className="border-t border-border pt-6">
      <h4 className="text-sm font-medium text-text mb-2">{t('currencies.title')}</h4>
      <div className="space-y-4">
        <ul className="border border-border rounded-sm divide-y divide-border">
          {enabled.map((c, idx) => {
            const phrases = usagePhrases(c.usage)
            const usageLine =
              phrases.length === 0
                ? t('currencies.usageNone')
                : phrases.map((p) => t(p.key, { count: p.count })).join(', ')
            return (
              <li key={c.code} className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="min-w-0">
                  {/* Below sm the state chips leave the name line as a
                      group: the wrapper claims a full line (basis-full) and
                      wraps under the name instead of squeezing the
                      truncating name span on a phone. Above sm it renders
                      inline and its own gap-2 matches this row's, so the
                      desktop layout is unchanged. */}
                  <span className="flex items-center gap-2 min-w-0 max-sm:flex-wrap max-sm:gap-y-1">
                    <span className="font-mono text-sm text-text shrink-0">{c.code}</span>
                    <span className="text-xs text-text-muted truncate">{currencyName(c.code, c.name)}</span>
                    <span className="text-xs text-text-muted shrink-0">{c.symbol}</span>
                    {(idx === 0 || c.is_hidden || c.is_custom) && (
                      <span className="flex items-center gap-2 shrink-0 max-sm:basis-full">
                        {idx === 0 && <span className={chipClass}>{t('currencies.mainChip')}</span>}
                        {c.is_hidden && <span className={chipClass}>{t('currencies.hiddenChip')}</span>}
                        {c.is_custom && <span className={chipClass}>{t('currencies.custom')}</span>}
                      </span>
                    )}
                  </span>
                  <span className="block text-[11px] text-text-muted truncate mt-0.5">{usageLine}</span>
                </span>
                {menuTrigger(c, idx)}
              </li>
            )
          })}
        </ul>
        <p className="text-[11px] text-text-muted">{t('currencies.primaryHelper')}</p>

        <button type="button" onClick={() => setAddOpen(true)} className={secondaryButtonClass}>
          <Plus size={13} className="inline mr-1" aria-hidden="true" />
          {t('currencies.addCurrencies')}
        </button>

        {/* Mount-per-use sheets: the conditional render IS the open/close,
            so every open seeds fresh state (empty selection, fresh usage
            fetch). The remove sheet latches its code at menu-click time. */}
        {addOpen && <AddCurrenciesSheet onClose={() => setAddOpen(false)} />}
        {removeCode && <CurrencyRemoveSheet code={removeCode} onClose={() => setRemoveCode(null)} />}
      </div>

      {/* Touch host for a row's menu; the sheet closes before running an
          action, so chaining into the remove sheet is safe. The context
          line names the currency the menu acts on. */}
      <ActionSheet
        open={!!menuRow}
        onClose={() => setMenuCode(null)}
        title={menuRow ? `${menuRow.code} - ${currencyName(menuRow.code, menuRow.name)}` : undefined}
        actions={menuRow && menuIdx >= 0 ? menuActions(menuRow, menuIdx) : []}
      />
    </div>
  )
}
