import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useOverlay } from '../../hooks/useOverlay'
import BottomSheet from './BottomSheet'

interface ModalProps {
  /** Whether the modal is visible. Caller still owns the source of truth. */
  open: boolean
  /** Called when the user requests close (Close button, scrim click, Escape). */
  onClose: () => void
  /** Panel body - caller provides form/list markup between the header row and
      the optional footer. The body is the scroll child: content that outgrows
      the panel cap scrolls under the pinned header and footer. */
  children: ReactNode
  /** Panel max-width. Defaults to 'md'. Ignored on mobile (sheets are full-width). */
  size?: 'sm' | 'md' | 'lg'
  /** Extra classes appended to the PANEL div (padding, flex layout). Never the
      scrim, and never a height cap or overflow class: the panel caps itself
      at 90vh and owns the scroll. */
  className?: string
  /** Dialog title, rendered on the left of the header row. The labeled Close
      button always occupies the right side of that row, so it can never
      overlap the title. */
  title?: string
  /** Action row pinned below the scrolling body (Cancel/primary pairs). The
      panel body scrolls while this row stays visible; on mobile it pins in
      the sheet's footer band, mirroring the header band. A form's submit
      button keeps working from here through the `form` attribute (give the
      body form an id and pass it on the button). Hosts without an action row
      pass nothing. */
  footer?: ReactNode
}

const SIZE_CLASS = {
  sm: 'max-w-sm',   // 384px
  md: 'max-w-lg',   // 512px
  lg: 'max-w-2xl',  // 672px
} as const

export default function Modal({
  open,
  onClose,
  children,
  size = 'md',
  className = '',
  title,
  footer,
}: ModalProps) {
  const { isMobile } = useBreakpoint()
  const { t } = useTranslation('common')
  // Desktop-only wiring - BottomSheet runs its own useOverlay on mobile.
  const panelRef = useOverlay(open && !isMobile, onClose)
  const hasFooter = footer != null && footer !== false

  // Header row: title left, labeled Close right, always rendered. The row is
  // centred so the Close label lines up with a single-line title (its touch
  // height floor is 44px); a long title clamps at two lines so it cannot pin
  // three. min-w-0 lets the title shrink to the space beside the Close
  // button instead of pushing the row wider than the panel on narrow
  // viewports. The row's bottom margin is the title-to-content spacing on
  // both viewports: desktop renders the row in the panel flow, mobile hands
  // it to the sheet's pinned header band, where the margin keeps the band's
  // hairline 16px under the title. shrink-0 keeps the row full-height in the
  // capped panel's flex column while the body scrolls.
  const header = (
    <div className="flex items-center justify-between gap-3 mb-4 shrink-0">
      {title ? (
        <h2 className="min-w-0 line-clamp-2 text-base font-semibold text-text">{title}</h2>
      ) : (
        <span aria-hidden="true" />
      )}
      <button
        type="button"
        onClick={onClose}
        className="-mr-1 shrink-0 flex items-center gap-1.5 px-2 py-1 pointer-coarse:min-h-[44px] rounded-sm text-xs font-medium text-text-muted hover:text-text hover:bg-surface-hover transition-colors"
      >
        <X size={14} strokeWidth={1.5} />
        {t('modal.close')}
      </button>
    </div>
  )

  // Mobile: same API, bottom-sheet presentation. The header row (with the
  // labeled Close button) is pinned in the sheet's header band, under the
  // drag handle, and an optional footer row pins in the sheet's footer band
  // above the bottom edge, so both stay visible while the body scrolls.
  if (isMobile) {
    return (
      <BottomSheet open={open} onClose={onClose} className={className} aria-label={title} header={header} footer={footer}>
        {children}
      </BottomSheet>
    )
  }

  if (!open) return null

  return (
    <>
      {/* Backdrop - visual scrim only (dismiss-on-outside-click is owned by the wrapper below,
          which sits above this at z-modal and would otherwise intercept the click). */}
      <div
        className="fixed inset-0 z-modal-backdrop bg-scrim backdrop-blur-sm"
        aria-hidden="true"
      />

      {/* Panel wrapper - centers the panel; sits above the backdrop. Clicking the dimmed area
          (i.e. the wrapper, NOT the panel) dismisses; the panel stops propagation so clicks
          inside the body/buttons don't bubble up and close the modal. */}
      <div
        className="fixed inset-0 z-modal flex items-center justify-center p-4"
        onClick={onClose}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          tabIndex={-1}
          className={`relative bg-surface border border-border rounded-sm w-full outline-hidden flex flex-col max-h-[90vh] ${SIZE_CLASS[size]} ${className}`}
          onClick={(e) => e.stopPropagation()}
        >
          {header}
          {/* The body is the scroll child, so the header row above and the
              pinned footer below stay visible while tall content scrolls.
              min-h-0 lets the flex item shrink below its content height, and
              the wrapper is a block-formatting context, so children's margins
              and anchored popups behave exactly as they did when the children
              sat directly in the panel. */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">{children}</div>
          {/* The slot owns the spacing above the actions: hosts render their
              action rows verbatim in this slot with only their own small top
              padding, so the 16px here lifts the common 8px row register to
              the 24px field-to-actions gap. Mobile pins this node in the
              sheet's footer band instead, where the band owns the geometry. */}
          {hasFooter && <div className="shrink-0 pt-4">{footer}</div>}
        </div>
      </div>
    </>
  )
}
