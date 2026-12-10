import { createContext, useContext } from 'react'

/** What the three-pane host offers the form shown in its pane. */
export interface ReceiptPaneGuard {
  /** Runs `target` now, or after the confirm while the form reports unsaved edits. */
  requestLeave: (target: () => void) => void
  /** The form's unsaved-edits state. */
  setDirty: (dirty: boolean) => void
}

/** Carries the guard of the three-pane host. Null everywhere else, so a form on the
 *  full page leaves without asking. */
export const ReceiptPaneGuardContext = createContext<ReceiptPaneGuard | null>(null)

export function useReceiptPaneGuard(): ReceiptPaneGuard | null {
  return useContext(ReceiptPaneGuardContext)
}

/** Runs one way out through the live guard: the host asks before `target` abandons
 *  unsaved edits, and runs it once the user discards them. Without a live guard (the
 *  full page, any other page) `target` runs at once. */
export function leaveThroughPaneGuard(guard: ReceiptPaneGuard | null, target: () => void): void {
  if (guard === null) {
    target()
    return
  }
  guard.requestLeave(target)
}

// The live three-pane host's guard, at module scope, for surfaces mounted outside the
// host's tree: the layout's ready notice, whose Check action must ask before it swaps
// the open receipt out from under unsaved edits. The host registers on arriving and
// unregisters on leaving; null whenever no receipt is open at 1024 and up.
let activePaneGuard: ReceiptPaneGuard | null = null

export function setActivePaneGuard(guard: ReceiptPaneGuard | null): void {
  activePaneGuard = guard
}

export function getActivePaneGuard(): ReceiptPaneGuard | null {
  return activePaneGuard
}
