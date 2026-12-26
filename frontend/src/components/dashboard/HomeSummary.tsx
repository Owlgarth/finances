import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { addDays } from 'date-fns'
import { useTranslation } from 'react-i18next'
import { plannedTransactionsApi, reportsApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useEnabledCurrencies } from '../../hooks/useDomain'
import { useHomeBudget } from '../../hooks/useHomeBudget'
import { toIsoDate } from '../../utils/dates'
import { displayPeriodName, formatAmount, formatDayMonth, sumAmounts } from '../../utils/format'
import { PAGE_SIZE_OPTIONS } from '../../utils/pageSize'
import ReservedNote from '../accounts/ReservedNote'
import InfoHint from '../common/InfoHint'

/** How far ahead the next bill is looked for. */
const BILL_WINDOW_DAYS = 31

interface Money {
  code: string
  amount: string
  /** The share of the amount that later-dated records already claim. */
  reserved?: string
}

interface TileProps {
  label: string
  hint: string
  hintAria: string
  to: string
  /** One line per currency, the main one first. */
  money: Money[]
  /** What stands in for the figures when there are none. */
  empty?: string
  note?: string
  loading?: boolean
}

function Tile({ label, hint, hintAria, to, money, empty, note, loading = false }: TileProps) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5 p-4 max-sm:py-3">
      <span className="flex items-center gap-1 text-xs text-text-muted">
        {label}
        <InfoHint text={hint} ariaLabel={hintAria} />
      </span>
      {loading && <span className="h-7 w-32 animate-pulse rounded-sm bg-surface-muted" />}
      <Link
        to={to}
        className="flex min-w-0 flex-col rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
      >
        {money.map(({ code, amount, reserved }, i) => (
          <span key={code} className="block">
            <span
              className={`block font-mono tabular-nums break-words ${i === 0 ? 'text-lg font-medium' : 'text-xs'} ${amount.startsWith('-') ? 'text-negative-text' : 'text-text'}`}
          >
              {formatAmount(amount)} {code}
            </span>
            <ReservedNote balance={amount} reserved={reserved} />
          </span>
        ))}
        {money.length === 0 && !loading && <span className="text-sm text-text">{empty}</span>}
      </Link>
      {note && <span className="truncate text-xs text-text-muted" title={note}>{note}</span>}
    </div>
  )
}

/** The three answers Home opens with: how much money there is, how much of
 *  this period's plan is still free, and which bill comes next. Each figure
 *  links to the page it comes from. A tile without a source (no account, no
 *  plan) stays out, and so does the whole row on an empty workspace. */
export default function HomeSummary() {
  const { t } = useTranslation('dashboard')
  const { workspace } = useWorkspace()
  const { data: currencies = [] } = useEnabledCurrencies()
  const { budget, currentPeriod, periodFailed, summary, hasPlan } = useHomeBudget()
  const { data: balances } = useQuery({
    queryKey: wsKey(workspace?.id, ['current-balances', false]),
    queryFn: () => reportsApi.currentBalances(false),
  })
  const from = toIsoDate(new Date())
  const to = toIsoDate(addDays(new Date(), BILL_WINDOW_DAYS))
  const { data: bills } = useQuery({
    queryKey: wsKey(workspace?.id, ['planned', 'next-bill', from]),
    queryFn: () =>
      plannedTransactionsApi.getAll({
        status: 'pending', type: ['expense'], start_date: from, end_date: to, ordering: 'planned_date', page_size: PAGE_SIZE_OPTIONS[0],
      }),
  })

  // The workspace's primary currency first.
  const rank = new Map(currencies.map((c, i) => [c.code, i]))
  const byRank = (a: Money, b: Money) => (rank.get(a.code) ?? rank.size) - (rank.get(b.code) ?? rank.size)

  const balancesByCode = new Map<string, string[]>()
  for (const account of balances?.accounts ?? []) {
    if (account.exclude_from_totals) continue
    balancesByCode.set(account.currency_code, [...(balancesByCode.get(account.currency_code) ?? []), account.balance])
  }
  const now = [...balancesByCode].map(([code, amounts]) => ({ code, amount: sumAmounts(amounts), reserved: balances?.reserved_totals?.[code] })).sort(byRank)
  if (now.length === 0) return null

  const free = Object.entries(summary?.totals ?? {})
    .map(([code, total]) => ({ code, amount: total.free_after_scheduled }))
    .sort(byRank)
  const bill = bills?.items[0]
  const about = (field: string) => t('summary.aboutAria', { field })

  const tiles: ReactNode[] = [
    <Tile key="now" label={t('summary.now')} hint={t('summary.nowHint')} hintAria={about(t('summary.now'))} to="/accounts" money={now} />,
  ]
  const freeLoading = budget != null && budget.cadence !== 'custom' && summary == null && !periodFailed
  if (budget != null && (freeLoading || hasPlan)) {
    tiles.push(
      <Tile
        key="free"
        label={t('summary.free')}
        hint={t('summary.freeHint')}
        hintAria={about(t('summary.free'))}
        to={`/budgets/${budget.id}`}
        money={free}
        note={currentPeriod ? `${budget.name} · ${displayPeriodName(currentPeriod)}` : budget.name}
        loading={freeLoading}
      />,
    )
  }
  if (bills != null) {
    tiles.push(
      <Tile
        key="bill"
        label={t('summary.bill')}
        hint={t('summary.billHint', { count: BILL_WINDOW_DAYS })}
        hintAria={about(t('summary.bill'))}
        to={bill ? `/planned/${bill.id}` : '/planned'}
        money={bill ? [{ code: bill.currency_code, amount: bill.amount }] : []}
        empty={t('summary.noBill')}
        note={bill ? `${bill.name} · ${formatDayMonth(bill.planned_date)}` : undefined}
      />,
    )
  }

  return (
    <section
      data-tour="summary"
      aria-label={t('summary.aria')}
      className="mb-4 flex divide-border rounded-sm border border-border bg-surface max-sm:flex-col max-sm:divide-y sm:divide-x"
    >
      {tiles}
    </section>
  )
}
