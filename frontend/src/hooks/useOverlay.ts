import { useEffect, useRef, useSyncExternalStore } from 'react'

// Overlays currently open, in mount order. Lets stacked overlays coordinate:
// Escape must close only the topmost one (e.g. a ConfirmDialog layered over a
// form modal - closing both would silently discard the form input).
const overlayStack: symbol[] = []

// The open overlays that cover the page. The guided tour is the exception: it
// points at the page, the phone's bottom bar included.
const coveringOverlays = new Set<symbol>()

// Change listeners for reactive readers (useOverlayActive). The stack itself
// is module state, so without these a subscriber would never re-render when
// the first overlay opens or the last one closes.
const stackListeners = new Set<() => void>()

function notifyStackChange() {
  for (const listener of stackListeners) listener()
}

function subscribeToStack(listener: () => void): () => void {
  stackListeners.add(listener)
  return () => {
    stackListeners.delete(listener)
  }
}

function getStackSnapshot(): boolean {
  return coveringOverlays.size > 0
}

// Refcounted body scroll lock - with stacked overlays, the lock releases only
// when the last one closes. Remembers the pre-lock inline style once.
let lockCount = 0
let previousBodyOverflow = ''

/**
 * True while any blocking overlay (Modal/BottomSheet) is open. Lets non-blocking
 * poppers with their own document-level Escape listeners (WorkspaceSelector)
 * yield the key to the overlay stack instead of co-firing.
 */
export function hasActiveOverlay(): boolean {
  return overlayStack.length > 0
}

/**
 * Reactive form of hasActiveOverlay(): re-renders the caller whenever the
 * first covering overlay opens or the last one closes. Persistent chrome that
 * must yield to overlays subscribes through this (the phone bottom nav hides
 * while any is open).
 */
export function useOverlayActive(): boolean {
  return useSyncExternalStore(subscribeToStack, getStackSnapshot)
}

function acquireScrollLock() {
  if (lockCount === 0) {
    previousBodyOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
  }
  lockCount += 1
}

function releaseScrollLock() {
  lockCount -= 1
  if (lockCount === 0) {
    document.body.style.overflow = previousBodyOverflow
  }
}

/**
 * Shared behavior for blocking overlays (Modal, BottomSheet): stack-aware
 * Escape-to-close, refcounted body scroll lock, and focus capture/restore.
 * Attach the returned ref to the panel element (give it `tabIndex={-1}`).
 * `coversPage: false` keeps the phone's bottom bar on screen.
 */
export function useOverlay(active: boolean, onClose: () => void, { coversPage = true }: { coversPage?: boolean } = {}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const id = useRef<symbol | null>(null)
  if (id.current === null) id.current = Symbol('overlay')

  // Keep the latest onClose without re-registering listeners each render.
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!active) return

    const self = id.current!
    overlayStack.push(self)
    if (coversPage) coveringOverlays.add(self)
    notifyStackChange()
    acquireScrollLock()

    const previouslyFocused = document.activeElement as HTMLElement | null
    panelRef.current?.focus()

    const handleKeydown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (overlayStack[overlayStack.length - 1] !== self) return
      onCloseRef.current()
    }
    document.addEventListener('keydown', handleKeydown)

    return () => {
      document.removeEventListener('keydown', handleKeydown)
      const index = overlayStack.indexOf(self)
      if (index !== -1) overlayStack.splice(index, 1)
      coveringOverlays.delete(self)
      notifyStackChange()
      releaseScrollLock()
      previouslyFocused?.focus()
    }
  }, [active, coversPage])

  return panelRef
}
