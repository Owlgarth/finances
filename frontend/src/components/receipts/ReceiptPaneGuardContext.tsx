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
