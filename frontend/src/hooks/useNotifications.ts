import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { notificationsApi } from '../api/client'
import type { NotificationSettingsPatch } from '../api/client'
import type { NotificationSettings } from '../types'
import { getApiErrorMessage } from '../utils/errors'

// Personal and spanning every workspace, so the keys carry no workspace id and
// the family is in WorkspaceContext's keep set.
const NOTIFICATIONS_KEY = ['notifications'] as const
const LIST_KEY = ['notifications', 'list'] as const
const UNREAD_KEY = ['notifications', 'unread'] as const
const SETTINGS_KEY = ['notifications', 'settings'] as const

/** New notifications appear on the server every 15 minutes. */
const REFRESH_MS = 5 * 60 * 1000

/** The number on the bell. */
export function useUnreadNotifications(): number {
  const { data = 0 } = useQuery({
    queryKey: UNREAD_KEY,
    queryFn: notificationsApi.unreadCount,
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: 'always',
  })
  return data
}

export function useNotificationList() {
  return useQuery({
    queryKey: LIST_KEY,
    queryFn: notificationsApi.list,
    // Payments may have been paid since the last visit.
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  })
}

export function useMarkNotificationsRead() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ids?: number[]) => notificationsApi.markRead(ids),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  })
}

export function useNotificationSettings() {
  return useQuery({ queryKey: SETTINGS_KEY, queryFn: notificationsApi.getSettings })
}

/** Saves one change at a time. The screen shows it at once; a refused save
 *  puts the server's values back and says why. */
export function useSaveNotificationSettings() {
  const queryClient = useQueryClient()
  const { t } = useTranslation('notifications')
  return useMutation({
    // One after another: an earlier answer must not overwrite a later change.
    scope: { id: 'notification-settings' },
    mutationFn: (patch: NotificationSettingsPatch) => notificationsApi.updateSettings(patch),
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: SETTINGS_KEY })
      queryClient.setQueryData<NotificationSettings>(SETTINGS_KEY, (old) =>
        old && { ...old, ...patch, rules: { ...old.rules, ...patch.rules } },
      )
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('settings.saveFailed'))),
    onSettled: () => queryClient.invalidateQueries({ queryKey: SETTINGS_KEY }),
  })
}

/** Tells the server the browser's time zone once, so "at 09:00" means the
 *  user's 09:00. A zone that is already stored is never replaced. */
export function useReportTimeZone(): void {
  const { data } = useNotificationSettings()
  const { mutate } = useMutation({ mutationFn: notificationsApi.updateSettings })
  const queryClient = useQueryClient()
  const isUnset = data?.timezone === ''
  useEffect(() => {
    if (!isUnset) return
    mutate(
      { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      { onSuccess: (saved) => queryClient.setQueryData(SETTINGS_KEY, saved) },
    )
  }, [isUnset, mutate, queryClient])
}
