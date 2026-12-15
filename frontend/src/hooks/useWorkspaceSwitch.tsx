import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { queryClient } from '../api/queryClient'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { useAuth } from '../contexts/AuthContext'
import { removeFormDraft } from '../utils/formDraft'
import { getApiErrorMessage } from '../utils/errors'
import { landingPathAfterSwitch } from '../utils/workspaceLanding'
import type { Workspace } from '../types'

/** How long the "Now in ..." notice holds its Switch back button. */
const SWITCH_NOTICE_MS = 6000

/** One switch notice at a time: a second switch replaces the previous notice
 *  instead of stacking, and the button dismisses by the same id. */
const SWITCH_NOTICE_TOAST_ID = 'workspace-switched'

/**
 * Shared workspace-switch handler for the switcher surfaces (sidebar
 * WorkspaceSelector dropdown, mobile AccountMenuSheet workspace rows, phone
 * header's WorkspaceSwitcherSheet).
 * `switchTo` runs `onDone` (close the host surface) on a same-workspace tap
 * and on success; on failure the surface stays open and a single unified
 * toast reports the error - no console.error, the toast is the signal.
 *
 * On success the app lands somewhere that exists: a page about one record of
 * the workspace being left goes to that record's list, list pages keep their
 * tab but drop record-naming filters, everything else stays put. A
 * "Now in ..." notice with a Switch back button offers the way back to the
 * exact page the user left.
 */
export function useWorkspaceSwitch() {
  const { switchWorkspace } = useWorkspace()
  const { user } = useAuth()
  const { t } = useTranslation('settings')
  const navigate = useNavigate()
  const [switchingToId, setSwitchingToId] = useState<number | null>(null)

  const switchTo = async (ws: Workspace, onDone?: () => void, returnTo?: string) => {
    // The Switch back button in the notice toast calls this through a closure
    // captured when the notice was raised, long after this render, so the
    // workspace and page being left are read fresh at call time: the cache
    // holds the server-confirmed current workspace, and the router keeps
    // window.location in step with the URL on screen. There is deliberately
    // no fallback to the render-time workspace: right after a switch the
    // cache entry is briefly absent (removed, then refetching), and the
    // notice closure's render-time value is then the workspace just left -
    // the switch-back's own target - so a fallback would trip the
    // same-workspace guard below and silently no-op the action. With the
    // entry absent the current workspace is simply unknown: the guard skips
    // and the switch proceeds.
    const previous = queryClient.getQueryData<Workspace>(['workspace-current'])
    const previousPath = window.location.pathname + window.location.search
    if (ws.id === previous?.id) {
      onDone?.()
      return
    }
    setSwitchingToId(ws.id)
    try {
      await switchWorkspace(ws.id)
      // The workspace being left's /new draft does not follow the user into
      // the new workspace; cleared only on a SUCCESSFUL switch (a failed one
      // leaves the user where they were, draft included). The generation bump
      // inside also aborts any pending /new controller flush.
      if (user && previous) removeFormDraft(user.id, previous.id)
      // A record page belongs to the workspace holding its record, so it
      // cannot follow the user across a switch: land where a page still
      // exists. Replace, not push - the address being left is the old
      // workspace's, and Back must not resurrect it. Switching back skips the
      // landing and returns to the remembered address instead, and raises no
      // notice of its own: the user chose the destination they are looking at.
      const landing = returnTo ?? landingPathAfterSwitch(window.location)
      if (landing !== previousPath) navigate(landing, { replace: true })
      if (!returnTo && previous) {
        // Part of the message, not a custom toast component: the library has
        // no action option, so the default skin, position and the app Toaster
        // stay (the UndoToast / ReceiptReadyNotice idiom). Dismissing before
        // switching back keeps a stale notice from outliving its purpose.
        toast(
          <span className="flex items-center">
            <span>{t('workspaceSelector.nowIn', { name: ws.name })}</span>
            <button
              type="button"
              onClick={() => {
                toast.dismiss(SWITCH_NOTICE_TOAST_ID)
                void switchTo(previous, undefined, previousPath)
              }}
              className="ml-3 shrink-0 rounded-sm text-[13px] font-semibold text-primary hover:text-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus touch-hit"
            >
              {t('workspaceSelector.switchBack')}
            </button>
          </span>,
          { id: SWITCH_NOTICE_TOAST_ID, duration: SWITCH_NOTICE_MS },
        )
      }
      onDone?.()
    } catch (error) {
      toast.error(getApiErrorMessage(error, t('workspaceSelector.switchFailed')))
    } finally {
      setSwitchingToId(null)
    }
  }

  return { switchingToId, switchTo }
}
