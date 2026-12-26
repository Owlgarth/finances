import { NavLink, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'

import { intListParam } from '../../utils/params'
import ActivityCalendarButton from './ActivityCalendarButton'
import ActivityReceiptsButton from './ActivityReceiptsButton'

// On phones the labels' side padding steps down, and once more under 375px:
// the row's trailing buttons share the line with this control, and the full
// padding is the first thing a narrow viewport cannot afford.
//
// Two touch floors: the viewport-keyed half covers phones (any pointer),
// the pointer-keyed half extends the 44px floor to touch tablets above
// 640px, where max-sm alone leaves the segments at the compact height.
// Fine pointers keep that compact py-1.5 height - the full control-height
// constant is deliberately not interpolated, since its 32px fine base
// would grow the header row at every desktop width.
//
// The keyboard-focus ring draws inside the segment (-outline-offset-2): the
// container clips at its own edge, so an outset ring would be cut off. The
// focused active segment adds a 4px surface-colored inner band for that ring
// to ride on - its own fill is the same ink as the ring color, and without
// the band the ring would vanish into the fill.
const SEGMENT_CLASS =
  'flex flex-1 items-center justify-center px-3 max-sm:px-2 max-[374px]:px-1.5 py-1.5 max-sm:min-h-[44px] pointer-coarse:min-h-[44px] text-xs font-medium transition-colors ' +
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus '

const ACTIVITY_TABS = [
  { to: '/transactions', labelKey: 'transactions', singleAccountFilter: false },
  { to: '/planned', labelKey: 'planned', singleAccountFilter: false },
  { to: '/transfers', labelKey: 'transfers', singleAccountFilter: true },
] as const

type ActivityTab = (typeof ACTIVITY_TABS)[number]

/** Query string a tab switch carries: the date range always travels when
 *  present; the account filter travels as a comma list between the two
 *  list pages and as a single id to Transfers only when exactly one
 *  account is selected (the transfers filter holds one id). Every other
 *  param stays behind - a tab switch is a scope change, not a filter
 *  copy. */
function carrySearch(tab: ActivityTab, params: URLSearchParams): string {
  const next = new URLSearchParams()
  const dateFrom = params.get('from')
  const dateTo = params.get('to')
  if (dateFrom) next.set('from', dateFrom)
  if (dateTo) next.set('to', dateTo)
  // One read covers both source shapes: the list pages' comma list and
  // Transfers' single id both parse as a list, so only the emit differs.
  const accountIds = intListParam(params, 'account')
  if (accountIds.length > 0) {
    if (tab.singleAccountFilter) {
      if (accountIds.length === 1) next.set('account', String(accountIds[0]))
    } else {
      next.set('account', accountIds.join(','))
    }
  }
  const search = next.toString()
  return search ? `?${search}` : ''
}

/** The Activity tab row: the three-segment control, and the row's two
 *  trailing buttons, which this component renders itself - the Receipts
 *  button (`ActivityReceiptsButton`, carrying the ready count) and the
 *  Calendar button (`ActivityCalendarButton`). The two share one box at the
 *  row's end, so a wrapping row moves them together. The control carries no
 *  width class: it sizes to its segments. */
export default function ActivityTabs() {
  const { t } = useTranslation('nav')
  const [searchParams] = useSearchParams()

  return (
    <>
      {/* The 2px gap keeps the active segment's fill off its neighbours. */}
      <div data-tour="activity-tabs" className="flex gap-0.5 border border-border rounded-none overflow-hidden">
        {ACTIVITY_TABS.map((tab, i) => (
          <NavLink
            key={tab.to}
            to={tab.to + carrySearch(tab, searchParams)}
            className={({ isActive }) =>
              SEGMENT_CLASS +
              (isActive
                ? 'bg-primary text-white focus-visible:border-4 focus-visible:border-surface '
                : 'bg-surface text-text-muted hover:text-text hover:bg-surface-hover ') +
              (i > 0 ? 'border-l border-border ' : '')
            }
          >
            {t(tab.labelKey)}
          </NavLink>
        ))}
      </div>
      <div className="ml-auto flex items-center gap-2 max-sm:gap-1">
        <ActivityReceiptsButton />
        <ActivityCalendarButton />
      </div>
    </>
  )
}
