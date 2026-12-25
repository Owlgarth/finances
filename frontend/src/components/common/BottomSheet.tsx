import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useOverlay } from '../../hooks/useOverlay'
import { useKeyboardInset } from '../../hooks/useKeyboardInset'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import { useDragToDismiss } from '../../hooks/useDragToDismiss'

interface BottomSheetProps {
  /** Whether the sheet is visible. Caller still owns the source of truth. */
  open: boolean
  /** Called when the user requests close (scrim tap, Escape, drag handle, close handle under reduced motion). */
  onClose: () => void
  /** Sheet body - caller provides header/form/footer/list markup. */
  children: ReactNode
  /** Content pinned under the drag handle: a sheet's title, a Close control, a
      search field. It stays visible while the panel scrolls and its background
      spans the panel's full width behind the caller's padding; a hairline marks
      the band's bottom edge once content has scrolled under it. A sheet without
      it keeps the plain drag-handle band of today. */
  header?: ReactNode
  /** Content pinned above the sheet's bottom edge: a form's action row. It
      stays visible while the panel scrolls, its background spans the panel's
      full width behind the caller's padding, and a hairline marks the band's
      top edge once content has scrolled under it. The band paints over the
      caller's padding-bottom below it (the header band's cap, mirrored), so
      nothing scrolled shows under a pinned footer on a padded sheet. A sheet
      without it keeps the plain bottom edge of today. */
  footer?: ReactNode
  /** Extra classes appended to the PANEL div (padding, flex layout). Never the scrim. */
  className?: string
  /** Accessible dialog name; set it when the children don't start with a heading. */
  'aria-label'?: string
  /** Names the dialog by a heading inside it (the `id` of a title in the header). Wins over `aria-label`. */
  'aria-labelledby'?: string
}

/**
 * Keeps the sheet mounted for `exitMs` after `open` flips false so the
 * slide-down animation can play before unmount.
 */
function useDelayedUnmount(open: boolean, exitMs: number): boolean {
  const [mounted, setMounted] = useState(open)

  // Close path (P5 - legit timer): hold `mounted` for `exitMs` after close so
  // the slide-out animation can play, then drop it. The cleanup cancels the
  // pending unmount when `open` flips back true mid-exit, so a fast reopen
  // reuses the still-mounted sheet.
  useEffect(() => {
    if (open) return
    const timer = setTimeout(() => setMounted(false), exitMs)
    return () => clearTimeout(timer)
  }, [open, exitMs])

  // Open path: self-healing mount. ANY render that observes open=true while
  // unmounted remounts immediately - guarded on the desired-vs-actual state,
  // so it is idempotent under re-render (StrictMode included) and, crucially,
  // recoverable: a prev-open latch variant could deadlock permanently
  // (prevOpen=true, mounted=false) when a parent's render-phase update
  // re-rendered this subtree and the latch applied while the mount update
  // was discarded - the latch then reports "already handled" on every
  // subsequent render and the sheet can never appear. Actual-vs-desired
  // guards cannot get stuck: the condition stays true until the state
  // actually changes.
  if (open && !mounted) setMounted(true)

  return mounted
}

/**
 * The universal mobile container: modals, selects, action
 * menus and pickers all render inside this on mobile. Slide-up panel pinned to
 * the bottom edge, scrim dismiss, body scroll-lock, safe-area padding.
 * The sticky top band doubles as a drag-to-dismiss surface: with the panel at
 * scroll top, dragging it down translates the sheet, and releasing past 25% of
 * the panel height or with a downward flick slides it off-screen (80ms) and
 * closes, while a shorter release settles back (120ms). Under reduced motion
 * the band renders as a close button instead.
 *
 * The same band is the sheet's pinned header when a `header` is passed: the
 * header renders under the drag handle, the band's background spans the
 * panel's full width, and a hairline shows at its bottom edge while the panel
 * is scrolled. A `footer` pins symmetrically in a band above the sheet's
 * bottom edge with the same bleed, a reserved top hairline, and a cap over
 * the caller's padding-bottom.
 */
export default function BottomSheet({
  open,
  onClose,
  children,
  header,
  footer,
  className = '',
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
}: BottomSheetProps) {
  const mounted = useDelayedUnmount(open, 80) // matches sheet-out duration
  const panelRef = useOverlay(open, onClose)
  const keyboardInset = useKeyboardInset(open)
  const { t } = useTranslation('common')
  // JS-side reduced-motion gate: the stylesheet's reduced-motion blocks only
  // collapse animation/transition durations - they cannot gate the gesture's
  // imperative transform writes, so the gesture is disabled here instead.
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const { handleProps, panelProps, dragging, dismissed } = useDragToDismiss({
    panelRef,
    onClose,
    enabled: open && !reducedMotion,
  })

  const bandRef = useRef<HTMLDivElement>(null)
  // A header or footer slot counts as set when React would render something
  // for it (null, undefined and false render nothing).
  const hasHeader = header != null && header !== false
  const hasFooter = footer != null && footer !== false
  // Whether the panel is scrolled. The bands' hairlines are reserved (always
  // 1px tall, transparent at the top) and only their colour changes, so the
  // first scroll moves nothing by a pixel.
  const [scrolled, setScrolled] = useState(false)

  // Mirror the panel's padding onto the panel element itself (the bands and
  // their pseudo-elements read the custom properties through inheritance) so
  // a band's background spans the panel's inner width while its content keeps
  // the body's text alignment. The top padding is read too because it is the
  // height of the strip the cap above the header band covers; the bottom
  // padding feeds the footer band's cap below it. The padding is the
  // caller's (the className) and changes with the breakpoint, so it is read
  // from the computed style and re-read whenever the panel's box or the
  // window changes size. DOM only, no React state. A layout effect: the
  // write must land before the first paint, or the band is seen inset for a
  // frame.
  useLayoutEffect(() => {
    const panel = panelRef.current
    const band = bandRef.current
    if ((!hasHeader && !hasFooter) || !mounted || !panel || !band) return
    const sync = () => {
      const { paddingLeft, paddingRight, paddingTop, paddingBottom } = getComputedStyle(panel)
      panel.style.setProperty('--sheet-bleed-left', paddingLeft)
      panel.style.setProperty('--sheet-bleed-right', paddingRight)
      panel.style.setProperty('--sheet-bleed-top', paddingTop)
      panel.style.setProperty('--sheet-bleed-bottom', paddingBottom)
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(panel)
    window.addEventListener('resize', sync)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', sync)
    }
  }, [hasHeader, hasFooter, mounted, panelRef])

  // A panel that is not mounted cannot be scrolled. A reopened sheet gets a
  // fresh panel at the top and no scroll event fires for it, so the hairline
  // flag is cleared here instead of waiting for the next scroll. Loop-safe:
  // the write leaves nothing for the guard to match on the re-render.
  if (!mounted && scrolled) setScrolled(false)

  if (!mounted) return null

  // Exit-keyframe suppression: after a drag released past the dismiss
  // threshold (or a gesture cut short by the sheet closing under the finger),
  // the panel's position lives in the inline transform - the exit keyframe
  // would restart from rest and visibly jump.
  const motion = dismissed || (dragging && !open) ? '' : open ? 'animate-sheet-in' : 'animate-sheet-out'
  const scrimMotion = open ? 'animate-scrim-in' : 'animate-scrim-out'

  // The bands' classes. Headerless: the plain drag-handle band, byte-identical
  // to the band every picker sheet has today. With a header the band bleeds
  // into the caller's left and right padding (the layout effect writes the
  // custom properties) and its bottom border is the reserved hairline,
  // transparent until scrolled. One colour utility at a time: two colour
  // utilities on one element resolve by compiled-sheet order, not by the
  // order in the className. The before:* utilities paint a cap over the strip
  // of scrolled content above the band (the caller's padding-top, mirrored by
  // the layout effect): paint only, so the band's rest position and the
  // handle row stay unchanged and a headerless sheet gets no cap. Tailwind's
  // before: variant supplies the pseudo-element's content by itself. The
  // footer band mirrors all of it below the panel: sticky bottom, reserved
  // top hairline, and an after:* cap over the caller's padding-bottom.
  const bandClass = hasHeader
    ? `sticky top-0 z-10 bg-surface border-b -ml-[var(--sheet-bleed-left)] -mr-[var(--sheet-bleed-right)] ${
        scrolled ? 'border-border' : 'border-transparent'
      } before:absolute before:inset-x-0 before:bottom-full before:h-[var(--sheet-bleed-top)] before:bg-surface`
    : 'sticky top-0 z-10 bg-surface'
  const footerBandClass = hasFooter
    ? `sticky bottom-0 z-10 bg-surface border-t -ml-[var(--sheet-bleed-left)] -mr-[var(--sheet-bleed-right)] ${
        scrolled ? 'border-border' : 'border-transparent'
      } after:absolute after:inset-x-0 after:top-full after:h-[var(--sheet-bleed-bottom)] after:bg-surface`
    : ''

  return (
    <>
      {/* Backdrop - visual scrim only (dismiss lives on the wrapper below, same
          structure as Modal.tsx and for the same z-order reason). */}
      <div
        className={`fixed inset-0 z-modal-backdrop bg-scrim backdrop-blur-sm ${scrimMotion}`}
        aria-hidden="true"
      />

      {/* Wrapper pins the panel to the bottom edge and owns scrim-tap dismiss;
          the panel stops propagation so taps inside don't close the sheet. */}
      <div
        className="fixed inset-0 z-modal flex items-end"
        style={keyboardInset ? { paddingBottom: keyboardInset } : undefined}
        onClick={onClose}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          tabIndex={-1}
          {...panelProps}
          onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}
          className={`relative w-full bg-surface border border-border rounded-t-sm max-h-[92dvh] overflow-y-auto overscroll-contain ${hasFooter ? 'pb-safe' : 'pb-[max(1rem,env(safe-area-inset-bottom))]'} outline-hidden ${motion} ${className}`}
          style={keyboardInset ? { maxHeight: `calc(100dvh - ${keyboardInset}px)` } : undefined}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Drag band - the drag-to-dismiss surface. Sticky so it stays the
              grab point at any scroll depth; the gesture itself only arms
              while the panel is scrolled to the top, so content scrolling
              always wins. Under reduced motion the band is a close button
              instead (the visible equivalent of the gesture); useOverlay
              still owns focus capture, so the button is not auto-focused. */}
          <div ref={bandRef} className={bandClass}>
            {reducedMotion ? (
              <button
                type="button"
                onClick={onClose}
                aria-label={t('bottomSheet.close')}
                className="flex w-full items-center justify-center pt-2 pb-1 pointer-coarse:min-h-[44px]"
              >
                <span className="h-1 w-9 rounded-sm bg-surface-muted" aria-hidden="true" />
              </button>
            ) : (
              <div
                {...handleProps}
                aria-hidden="true"
                className="flex w-full items-center justify-center pt-2 pb-1 pointer-coarse:min-h-[44px] touch-none cursor-grab active:cursor-grabbing select-none"
              >
                <div className="h-1 w-9 rounded-sm bg-surface-muted" />
              </div>
            )}
            {hasHeader && (
              <div className="flow-root pl-[var(--sheet-bleed-left)] pr-[var(--sheet-bleed-right)]">
                {/* flow-root keeps the header's own bottom margin inside the
                    band: a plain block lets it collapse through the band's
                    bottom edge, which would put the hairline right under the
                    title instead of 16px under it. The padding re-applies
                    what the band's negative margins took away, so the
                    header's text lines up with the body's. */}
                {header}
              </div>
            )}
          </div>

          {children}

          {/* Footer band - the pinned footer row, mirrored from the header
              band: sticky at the scrollport's bottom edge so it stays the
              resting place of the actions at any scroll depth, with the
              flow-root keeping the row's own margins inside the band and the
              padding re-applying what the band's negative margins took away. */}
          {hasFooter && (
            <div className={footerBandClass}>
              {/* pb-4: pb-safe on the panel overrides the caller's bottom
                  padding, so the buttons need their own space below. */}
              <div className="flow-root pb-4 pl-[var(--sheet-bleed-left)] pr-[var(--sheet-bleed-right)]">
                {footer}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  )
}
