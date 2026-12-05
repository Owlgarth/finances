// Mouse drag that moves a calendar chip to another day: press a pending
// planned chip, travel past a small slop, and the cell under the pointer
// becomes the drop candidate; releasing over a different day moves the
// item. Desktop band and fine pointers only - the call site arms the
// machinery, and each gesture additionally requires a mouse pointer, so a
// touch device never starts one even at the same viewport width.
//
// Construction follows the app's shared gesture rules (the same shape
// useHorizontalStepDrag / SwipeRow / useDragToDismiss are built on):
// per-gesture state lives in one ref, handlers are fresh per render, React
// state flips only at phase boundaries (drag start, the hovered cell
// changing, the gesture ending) - never per frame. A drag that crossed the
// slop eats its trailing click through the transient one-shot window-capture
// swallow, so the release never lands as a click on the chip's record link.
// A fourth copy of that swallow now exists across the gesture surfaces;
// unifying them is its own extraction task, not a drive-by here.

import { useEffect, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent, PointerEvent as ReactPointerEvent } from 'react'
import type { CalendarEntry } from '../types'

/** Per-gesture machine state. Lives in a ref so a mid-gesture re-render
 *  (query refetch) never restarts or double-fires the gesture. */
interface GestureState {
  pointerId: number
  startX: number
  startY: number
  sourceKey: string
  sourceDate: string
  entry: CalendarEntry
  /** False until the pointer travels past the slop - sub-slop movement
   *  stays a plain click on the chip's link. */
  active: boolean
}

/** The render-facing slice of a live drag: what to mute (the source chip)
 *  and where the drop would land (the highlighted cell). */
export interface CalendarChipDragState {
  sourceKey: string
  sourceDate: string
  /** The cell under the pointer, or null once it leaves the grid. */
  hoverIso: string | null
}

export interface CalendarChipDragOptions {
  /** Machinery gate: false makes every handler a no-op. The desktop-band
   *  and writer checks live at the call site. */
  enabled: boolean
  /** The grid's draggable entries by chip key (`${kind}-${id}`, the chip's
   *  data attribute). Read fresh per gesture from the render closure. */
  entries: Map<string, CalendarEntry>
  /** A release over a different day. Drops on the source day never fire. */
  onDrop: (entry: CalendarEntry, toDate: string) => void
  /** Travel (CSS px) before the gesture becomes a drag. Default 8. */
  slop?: number
}

export interface CalendarChipDrag {
  handlers: {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void
    /** A chip's body is a link and links are natively draggable - the
     *  browser's HTML5 drag would steal the pointer stream mid-gesture. */
    onDragStart: (e: ReactDragEvent<HTMLElement>) => void
  }
  /** The live drag for rendering; null while idle. */
  drag: CalendarChipDragState | null
  /** Whether the machinery is armed - chips mark themselves as drag
   *  sources only when it is. */
  enabled: boolean
}

/** The date of the nearest `[data-date]` ancestor - the day cell the
 *  pointer is over. */
function cellUnderPointer(target: EventTarget | null): string | null {
  const el = target as HTMLElement | null
  const cell = el?.closest('[data-date]')
  return cell instanceof HTMLElement ? (cell.dataset.date ?? null) : null
}

export function useCalendarChipDrag({ enabled, entries, onDrop, slop = 8 }: CalendarChipDragOptions): CalendarChipDrag {
  const stateRef = useRef<GestureState | null>(null)
  const [drag, setDrag] = useState<CalendarChipDragState | null>(null)

  // The browser synthesizes the drag's trailing click (if it synthesizes
  // one at all) in the same input turn as the release, so a one-shot
  // window-capture listener removed on the next macrotask eats exactly
  // that click and nothing else - a click that arrives later (keyboard
  // Enter on the chip) can never collide with it. Keep in sync with the
  // copies in useHorizontalStepDrag, SwipeRow and useDragToDismiss.
  const swallowTrailingClick = () => {
    const swallow = (click: MouseEvent) => {
      click.stopPropagation()
      click.preventDefault()
    }
    window.addEventListener('click', swallow, true)
    window.setTimeout(() => window.removeEventListener('click', swallow, true), 0)
  }

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (!enabled || !e.isPrimary || e.button !== 0 || e.pointerType !== 'mouse') return
    const el = e.target as HTMLElement | null
    // The drag handle is the chip's body; its kebab keeps its own click
    // (a press that strays a few pixels must not move the item).
    if (el?.closest('button') != null) return
    const chip = el?.closest('[data-entry-drag]')
    if (!(chip instanceof HTMLElement)) return
    const key = chip.dataset.entryDrag
    if (key === undefined) return
    const entry = entries.get(key)
    const sourceDate = cellUnderPointer(e.target)
    if (entry === undefined || sourceDate === null) return
    stateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      sourceKey: key,
      sourceDate,
      entry,
      active: false,
    }
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const s = stateRef.current
    if (!s || e.pointerId !== s.pointerId) return
    if (!s.active) {
      if (Math.abs(e.clientX - s.startX) < slop && Math.abs(e.clientY - s.startY) < slop) return
      s.active = true
      setDrag({ sourceKey: s.sourceKey, sourceDate: s.sourceDate, hoverIso: cellUnderPointer(e.target) })
      return
    }
    const hoverIso = cellUnderPointer(e.target)
    // React bails out when the hovered cell is unchanged - the update
    // fires on cell crossings only, a handful per gesture.
    setDrag((prev) =>
      prev !== null && prev.hoverIso === hoverIso ? prev : { sourceKey: s.sourceKey, sourceDate: s.sourceDate, hoverIso },
    )
  }

  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const s = stateRef.current
    if (!s || e.pointerId !== s.pointerId) return
    stateRef.current = null
    if (!s.active) return
    swallowTrailingClick()
    setDrag(null)
    const hoverIso = cellUnderPointer(e.target)
    if (hoverIso !== null && hoverIso !== s.sourceDate) onDrop(s.entry, hoverIso)
  }

  const onPointerCancel = (e: ReactPointerEvent<HTMLElement>) => {
    const s = stateRef.current
    if (!s || e.pointerId !== s.pointerId) return
    stateRef.current = null
    setDrag(null)
  }

  const onDragStart = (e: ReactDragEvent<HTMLElement>) => {
    e.preventDefault()
  }

  // Without pointer capture the release can land outside the grid, where
  // the React handlers never hear it and a live drag would stick (muted
  // source, frozen highlight). While a drag is live, window-level enders
  // clear it; an in-grid release ends through the React handler first and
  // these find nothing left to do.
  const dragging = drag !== null
  useEffect(() => {
    if (!dragging) return
    const end = () => {
      stateRef.current = null
      setDrag(null)
    }
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    return () => {
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
  }, [dragging])

  return {
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onDragStart },
    drag,
    enabled,
  }
}
