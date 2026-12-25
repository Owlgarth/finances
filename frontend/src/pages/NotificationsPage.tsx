import { useNavigate } from 'react-router-dom'
import { Bell, CalendarClock, Landmark, Wallet } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import PageHeader from '../components/layout/PageHeader'
import EmptyState from '../components/common/EmptyState'
import { SkeletonRows } from '../components/common/Skeleton'
import { secondaryButtonClass } from '../components/common/formStyles'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { useMarkNotificationsRead, useNotificationList } from '../hooks/useNotifications'
import { useWorkspaceSwitch } from '../hooks/useWorkspaceSwitch'
import type { AppNotification, NotificationKind } from '../types'
import { getApiErrorMessage } from '../utils/errors'
import { formatAmount } from '../utils/format'
import { notificationPath, notificationText } from '../utils/notifications'

const KIND_ICONS: Record<NotificationKind, LucideIcon> = {
  payment_due: CalendarClock,
  income_due: CalendarClock,
  overdue: CalendarClock,
  budget_limit: Wallet,
  low_balance: Landmark,
}

export default function NotificationsPage() {
  const { t } = useTranslation('notifications')
  const navigate = useNavigate()
  const { workspace, workspaces } = useWorkspace()
  const { switchTo } = useWorkspaceSwitch()
  const { data, isLoading, isError } = useNotificationList()
  const markRead = useMarkNotificationsRead()
  const items = data?.items ?? []

  const open = (item: AppNotification) => {
    if (!item.is_read) markRead.mutate([item.id])
    const path = notificationPath(item)
    const other = workspaces.find((ws) => ws.id === item.workspace_id)
    if (other && other.id !== workspace?.id) void switchTo(other, undefined, path)
    else navigate(path)
  }

  return (
    <div className="p-6 max-sm:p-0 max-w-3xl mx-auto">
      <PageHeader
        title={t('title')}
        showAccountActions
        actions={
          <>
            {!!data?.unread_count && (
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={markRead.isPending}
                onClick={() =>
                  markRead.mutate(undefined, {
                    onError: (error) => toast.error(getApiErrorMessage(error, t('markFailed'))),
                  })
                }
              >
                {t('markAll')}
              </button>
            )}
            <button
              type="button"
              className={secondaryButtonClass}
              onClick={() => navigate('/settings?section=notifications')}
            >
              {t('openSettings')}
            </button>
          </>
        }
      />
      {isLoading && <SkeletonRows />}
      {isError && <p className="text-sm text-negative-text">{t('loadFailed')}</p>}
      {data && items.length === 0 && (
        <EmptyState
          icon={<Bell size={48} strokeWidth={1.5} className="text-text-muted/30" aria-hidden="true" />}
          heading={t('emptyTitle')}
          message={t('emptyBody')}
        />
      )}
      {items.length > 0 && (
        <ul className="border border-border divide-y divide-border bg-surface">
          {items.map((item) => {
            const Icon = KIND_ICONS[item.kind]
            const planned = item.planned_id != null
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => open(item)}
                  className="w-full flex items-start gap-3 px-3 py-3 text-left hover:bg-surface-hover transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus"
                >
                  <Icon
                    size={16}
                    strokeWidth={1.5}
                    className={`mt-0.5 shrink-0 ${item.is_read ? 'text-text-muted' : 'text-primary'}`}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1">
                    <span className={`block text-sm break-words text-text ${item.is_read ? '' : 'font-semibold'}`}>
                      {item.name}
                      {!item.is_read && <span className="sr-only"> {t('unread')}</span>}
                    </span>
                    <span
                      className={`block text-xs mt-0.5 ${item.kind === 'overdue' || item.kind === 'low_balance' ? 'text-negative-text' : 'text-text-muted'}`}
                    >
                      {notificationText(item, t)}
                    </span>
                    {workspaces.length > 1 && (
                      <span className="block text-[11px] text-text-muted mt-0.5 truncate">{item.workspace_name}</span>
                    )}
                  </span>
                  {planned && (
                    <span className="shrink-0 font-mono text-xs tabular-nums text-text">
                      {formatAmount(item.amount, item.currency_code)}
                    </span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
