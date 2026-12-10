import { useSyncExternalStore } from 'react'

/**
 * How many of a receipt's flagged item rows its check screen has retired (one
 * row per edit or "it is correct"), keyed by receipt id, at module scope. The
 * check screen publishes the count and the receipts list's row reads it, so an
 * edit lowers both counts in the same beat and the two numbers can never drift
 * apart. The count lives only while the check screen does: it is cleared when
 * the screen leaves, so a receipt left unsaved keeps its own full count.
 */
const checkedCounts = new Map<number, number>()
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The retired-row count of one receipt, for a surface that shows its to-check
 *  count beside the check screen's own. */
export function useCheckedRowCount(receiptId: number): number {
  return useSyncExternalStore(subscribe, () => checkedCounts.get(receiptId) ?? 0)
}

export function setCheckedRowCount(receiptId: number, count: number): void {
  if (checkedCounts.get(receiptId) === count) return
  checkedCounts.set(receiptId, count)
  notify()
}

export function clearCheckedRowCount(receiptId: number): void {
  if (!checkedCounts.delete(receiptId)) return
  notify()
}
