/**
 * The guided tour: its steps, and the arithmetic that places the card.
 *
 * A step names a page and the element to highlight there. Elements are marked
 * in the markup with `data-tour="name"`; one name may sit on several elements
 * (the sidebar row and the phone tab), and the first visible one is used.
 */

export interface TourStep {
  key: 'welcome' | 'home' | 'accounts' | 'add' | 'activity' | 'filters' | 'planned' | 'budgets' | 'reminders' | 'search' | 'finish'
  path: string
  /** `data-tour` names in order of preference; empty for a card without a highlight. */
  targets: readonly string[]
  /** Shown only to people who may add records. */
  needsWrite?: boolean
}

export const TOUR_STEPS: readonly TourStep[] = [
  { key: 'welcome', path: '/', targets: [] },
  { key: 'home', path: '/', targets: ['summary', 'setup', 'nav-home'] },
  { key: 'accounts', path: '/accounts', targets: ['nav-accounts'] },
  { key: 'add', path: '/transactions', targets: ['add'], needsWrite: true },
  { key: 'activity', path: '/transactions', targets: ['activity-tabs'] },
  { key: 'filters', path: '/transactions', targets: ['filters'] },
  { key: 'planned', path: '/planned', targets: ['recurring'] },
  { key: 'budgets', path: '/budgets', targets: ['nav-budgets'] },
  { key: 'reminders', path: '/', targets: ['notifications'] },
  { key: 'search', path: '/', targets: ['search'] },
  { key: 'finish', path: '/', targets: ['menu'] },
]

export interface Box {
  top: number
  left: number
  width: number
  height: number
}

export interface Size {
  width: number
  height: number
}

/** Space between the highlighted element and its frame. */
const FRAME = 4
/** Space between the frame and the card. */
const GAP = 12
/** Smallest space between the card and the edge of the screen. */
export const TOUR_MARGIN = 16

/** The first visible element for the names, trying them in order. */
export function findTourTarget(names: readonly string[]): HTMLElement | null {
  for (const name of names) {
    for (const element of document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)) {
      const { width, height } = element.getBoundingClientRect()
      if (width > 0 && height > 0) return element
    }
  }
  return null
}

/** The frame around an element, cut to what is on screen. */
export function frameBox(target: Box, view: Size): Box {
  const top = Math.max(target.top - FRAME, 0)
  const left = Math.max(target.left - FRAME, 0)
  const bottom = Math.min(target.top + target.height + FRAME, view.height)
  const right = Math.min(target.left + target.width + FRAME, view.width)
  return { top, left, width: Math.max(right - left, 0), height: Math.max(bottom - top, 0) }
}

/**
 * Where the card goes: beside an element in the left third of the screen (the
 * sidebar), otherwise below it, above it, or at the bottom of the screen when
 * the element leaves no room. Without a frame the card is centered.
 */
export function placeTourCard(frame: Box | null, card: Size, view: Size): { top: number; left: number } {
  const maxTop = view.height - card.height - TOUR_MARGIN
  const maxLeft = view.width - card.width - TOUR_MARGIN
  const clamp = (value: number, max: number) => Math.max(TOUR_MARGIN, Math.min(value, max))
  if (!frame) return { top: clamp((view.height - card.height) / 2, maxTop), left: clamp((view.width - card.width) / 2, maxLeft) }

  const right = frame.left + frame.width
  if (right < view.width / 3 && right + GAP <= maxLeft) {
    return { top: clamp(frame.top, maxTop), left: right + GAP }
  }
  const left = clamp(frame.left, maxLeft)
  const below = frame.top + frame.height + GAP
  if (below <= maxTop) return { top: below, left }
  const above = frame.top - GAP - card.height
  if (above >= TOUR_MARGIN) return { top: above, left }
  return { top: clamp(maxTop, maxTop), left }
}
