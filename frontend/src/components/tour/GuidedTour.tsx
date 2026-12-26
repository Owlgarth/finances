import { useEffect, useId, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { authApi } from '../../api/client'
import { useUserPreferences } from '../../contexts/UserPreferencesContext'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useOverlay, useOverlayActive } from '../../hooks/useOverlay'
import { usePermissions } from '../../hooks/usePermissions'
import type { UserPreferences } from '../../types'
import { findTourTarget, frameBox, placeTourCard, TOUR_STEPS, type Box } from '../../utils/tour'
import { primaryButtonClass, secondaryButtonClass } from '../common/formStyles'

/** How long a step waits for its first-choice element while the page loads. */
const PREFERRED_WAIT_MS = 800
/** How long it waits for any of them before the card is shown without a highlight. */
const TARGET_WAIT_MS = 2000

interface Layout {
  step: string
  frame: Box | null
  top: number
  left: number
}

/**
 * A short tour over the real pages: each step opens a page, highlights one
 * element and says what it is for. It opens by itself on Home until the user
 * finishes or skips it once (`tutorial_seen`, kept with the account), and again
 * from any link to `/?tour=1`.
 */
export default function GuidedTour() {
  const { t } = useTranslation('tour')
  const navigate = useNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()
  const { workspace } = useWorkspace()
  const { canWrite } = usePermissions()
  const { preferences } = useUserPreferences()
  const pageCovered = useOverlayActive()
  const titleId = useId()
  const bodyId = useId()

  const [index, setIndex] = useState<number | null>(null)
  // Closed once: do not open by itself again before the next visit, even when
  // saving the answer failed.
  const [closed, setClosed] = useState(false)
  // The history entry whose `?tour=1` was already answered.
  const [answeredKey, setAnsweredKey] = useState<string | null>(null)
  const [layout, setLayout] = useState<Layout | null>(null)
  const nextRef = useRef<HTMLButtonElement>(null)

  const steps = canWrite ? TOUR_STEPS : TOUR_STEPS.filter((step) => !step.needsWrite)
  const step = index === null ? null : steps[Math.min(index, steps.length - 1)]

  const onHome = location.pathname === '/'
  const tourLink = onHome && new URLSearchParams(location.search).get('tour') === '1'
  const requested = tourLink && location.key !== answeredKey
  const firstVisit = onHome && !closed && !pageCovered && preferences?.tutorial_seen === false
  // Open in render, not an effect: `?tour=1` arrives through the router, from
  // paths no single event handler observes. Loop-safe by construction - both
  // writes disprove this guard on the immediate re-render (index is no longer
  // null), so it can fire exactly once per history entry.
  if (index === null && workspace && (requested || firstVisit)) {
    setIndex(0)
    setAnsweredKey(location.key)
  }

  const openPage = (path: string) => {
    // Replace: the browser's Back button should not replay the tour.
    // Other parameters stay: the lists keep their dates there.
    if (location.pathname !== path || tourLink) navigate(path, { replace: true })
  }
  const goTo = (next: number) => {
    setIndex(next)
    openPage(steps[next].path)
  }
  const close = () => {
    setIndex(null)
    setLayout(null)
    setClosed(true)
    openPage('/')
    if (preferences?.tutorial_seen !== false) return
    queryClient.setQueryData<UserPreferences>(['user-preferences'], { ...preferences, tutorial_seen: true })
    // Not worth an error message: the tour would only be offered once more.
    authApi.updatePreferences({ tutorial_seen: true }).catch(() => undefined)
  }

  const cardRef = useOverlay(step !== null, close, { coversPage: false })

  // Follows the element on every frame while a step is open: pages load, lists
  // grow and screens rotate, and there is no single event for all of that.
  useEffect(() => {
    if (!step) return
    let started: number | null = null
    let frameId = 0
    let shown = ''
    let scrolledAt = ''
    const tick = (now: number) => {
      frameId = requestAnimationFrame(tick)
      const card = cardRef.current
      if (!card) return
      started ??= now
      const waited = now - started
      const element = findTourTarget(waited < PREFERRED_WAIT_MS ? step.targets.slice(0, 1) : step.targets)
      if (!element && step.targets.length > 0 && waited < TARGET_WAIT_MS) return

      const view = { width: document.documentElement.clientWidth, height: window.innerHeight }
      let frame: Box | null = null
      if (element) {
        const { top, left, width, height } = element.getBoundingClientRect()
        const at = `${top}:${height}`
        if ((top < 0 || top + height > view.height) && at !== scrolledAt) {
          scrolledAt = at
          element.scrollIntoView({ block: height > view.height ? 'start' : 'center' })
          return
        }
        frame = frameBox({ top, left, width, height }, view)
      }
      const place = placeTourCard(frame, { width: card.offsetWidth, height: card.offsetHeight }, view)
      const next: Layout = { step: step.key, frame, ...place }
      const key = JSON.stringify(next)
      if (key !== shown) {
        shown = key
        setLayout(next)
        return
      }
      // The card holds the focus: opening a page moves it to the page's title.
      if (document.activeElement === card || !card.contains(document.activeElement)) nextRef.current?.focus()
    }
    frameId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frameId)
  }, [step, cardRef])

  if (!step || index === null) return null

  const placed = layout?.step === step.key ? layout : null
  const isFirst = index === 0
  const isLast = index >= steps.length - 1

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') {
      // Tab goes round inside the card.
      const buttons = [...(cardRef.current?.querySelectorAll('button') ?? [])]
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
      e.preventDefault()
      buttons[(at + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus()
    } else if (e.key === 'ArrowRight' && !isLast) goTo(index + 1)
    else if (e.key === 'ArrowLeft' && !isFirst) goTo(index - 1)
    // The search shortcut would open under the tour.
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  return (
    <>
      {/* Keeps clicks and scrolling away from the page. The shade itself is the
          frame's outer shadow, so the framed element stays clear. */}
      <div className={`fixed inset-0 z-modal-backdrop ${placed?.frame ? '' : 'bg-tour-shade'}`} aria-hidden="true" />
      {placed?.frame && (
        <div
          aria-hidden="true"
          data-testid="tour-frame"
          style={placed.frame}
          className="fixed z-modal-backdrop pointer-events-none rounded-sm outline-2 outline-white shadow-[0_0_0_200vmax_var(--color-tour-shade)]"
        />
      )}
      {/* Keyed by step: a new dialog is announced by screen readers. */}
      <div
        key={step.key}
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        style={{ top: placed?.top ?? 0, left: placed?.left ?? 0 }}
        className={`fixed z-modal w-80 max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto bg-surface border border-border rounded-sm p-4 outline-hidden ${placed ? '' : 'invisible'}`}
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id={titleId} className="text-sm font-semibold text-text">{t(`${step.key}.title`)}</h2>
          {/* The welcome card can open before the role is known, and the role decides the number of steps. */}
          {!isFirst && (
            <span className="shrink-0 font-mono text-[11px] leading-5 text-text-muted">
              {t('progress', { current: index, total: steps.length - 1 })}
            </span>
          )}
        </div>
        <p id={bodyId} className="mt-2 text-sm text-text-muted">{t(`${step.key}.body`)}</p>
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {!isLast && (
            <button
              type="button"
              onClick={close}
              className="mr-auto -ml-2 px-2 py-1 pointer-coarse:min-h-[44px] rounded-sm text-xs font-medium text-text-muted hover:text-text hover:bg-surface-hover transition-colors"
            >
              {isFirst ? t('notNow') : t('skip')}
            </button>
          )}
          {!isFirst && (
            <button type="button" onClick={() => goTo(index - 1)} className={secondaryButtonClass}>
              {t('back')}
            </button>
          )}
          <button
            ref={nextRef}
            type="button"
            onClick={() => (isLast ? close() : goTo(index + 1))}
            className={primaryButtonClass}
          >
            {isLast ? t('done') : isFirst ? t('start') : t('next')}
          </button>
        </div>
      </div>
    </>
  )
}
