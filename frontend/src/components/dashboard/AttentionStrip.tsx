import { Fragment } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { addDays, differenceInCalendarDays, parseISO } from 'date-fns'
import { useTranslation } from 'react-i18next'
import { reportsApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useReceiptEntryPoints } from '../../hooks/useReceipts'
import { monthRange, toIsoDate } from '../../utils/dates'

/** The no-entries part shows once the newest transaction is this many
 *  days back: two weeks of silence means recording has visibly lapsed.
 *  Shorter gaps are ordinary (weekend batches of entries) and never nag. */
const NO_ENTRIES_MIN_DAYS = 14

/** One strip part: a link to the list that fixes what the count counts. */
interface StripPart {
  to: string
  label: string
}

// Shared classes for the strip's links: an inline link with the expanded
// tap area and the visible focus ring (the budget page's inline-link idiom).
const partLinkClass =
  'rounded-sm px-1 hover:bg-surface-hover transition-colors touch-hit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

/**
 * One line at the top of Home naming everything that needs doing: a count
 * per problem, each part a link to the list that fixes it. It disappears
 * once every count is zero and can never be dismissed. The receipts part
 * shares the receipts entry points' visibility rules (hidden for viewers
 * and while no parser is configured, unless receipts are already stored),
 * so its count comes from useReceiptEntryPoints rather than from the
 * report's receipts_to_check.
 */
export default function AttentionStrip() {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('dashboard')
  const { visible: receiptsVisible, readyCount } = useReceiptEntryPoints()
  // Nested under the 'transactions' family: the strip aggregates the rows
  // the lists show, so every transaction mutation's invalidation refetches
  // it too. Planned and receipt corrections ride the window-focus refetch
  // and the shared receipts cache (the receipts list's cadence).
  const { data } = useQuery({
    queryKey: wsKey(workspace?.id, ['transactions', 'home-attention']),
    queryFn: () => reportsApi.homeAttention(),
    refetchOnWindowFocus: 'always',
  })

  // Judge nothing before the counts exist: the strip stays out of the tree
  // on a cold load (no empty-then-filled flash), and a failed report reads
  // as nothing to do - the next Home mount tries again.
  if (data == null) return null

  const now = new Date()
  // The uncategorized count covers the current calendar month only, so its
  // link carries the same bounds and the list holds exactly the counted
  // rows (the budget page's outside-the-budget link builds its URL the
  // same way). An explicit date bound on the destination also stops the
  // list pages from materializing their own default ranges over it.
  const month = monthRange(now.getFullYear(), now.getMonth())
  // Today is not overdue, so the planned window ends yesterday: pending
  // items dated up to yesterday are exactly the counted set.
  const yesterday = toIsoDate(addDays(now, -1))
  const daysSinceLast =
    data.last_transaction_date != null
      ? differenceInCalendarDays(now, parseISO(data.last_transaction_date))
      : null

  const parts: StripPart[] = []
  if (data.uncategorized_count > 0) {
    parts.push({
      to: `/transactions?type=expense&uncategorized=1&from=${month.from}&to=${month.to}`,
      label: t('attention.uncategorized', { count: data.uncategorized_count }),
    })
  }
  if (data.overdue_planned_count > 0) {
    parts.push({
      to: `/planned?status=pending&to=${yesterday}`,
      label: t('attention.overdue', { count: data.overdue_planned_count }),
    })
  }
  if (daysSinceLast != null && daysSinceLast >= NO_ENTRIES_MIN_DAYS) {
    parts.push({ to: '/transactions', label: t('attention.noEntries', { count: daysSinceLast }) })
  }
  if (receiptsVisible && readyCount > 0) {
    parts.push({ to: '/receipts', label: t('receipts.toCheck', { count: readyCount }) })
  }

  if (parts.length === 0) return null

  return (
    <div className="bg-surface border border-border rounded-sm p-4 mb-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-text">
        {parts.map((part, index) => (
          <Fragment key={part.to}>
            {index > 0 && (
              <span className="text-text-muted" aria-hidden="true">
                {' · '}
              </span>
            )}
            <Link to={part.to} className={partLinkClass}>
              {part.label}
            </Link>
          </Fragment>
        ))}
      </div>
    </div>
  )
}
