import type { ReactNode } from 'react'
import { useEffect, useRef } from 'react'
import { ChevronLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { useKeyboardInset } from '../../hooks/useKeyboardInset'
import { BOTTOM_NAV_CLEARANCE, STICKY_FOOTER_BAND_CLASS, STICKY_FOOTER_PHONE_BOTTOM_CLASS } from './bottomNavClearance'
import { iconButtonClass } from '../common/formStyles'

interface FormPageProps {
  /** Form title. UI text - callers pass a t()'d string. */
  title: string
  /** Called when the user leaves the form via the back affordance. The caller
      owns any unsaved-changes confirmation. */
  onClose: () => void
  /** Optional action rendered at the right end of the title row. */
  headerAction?: ReactNode
  /** Hides the header action on phones (below 640 px) so the title gets the whole row; offer the action another way there. */
  hideHeaderActionOnPhone?: boolean
  /** Sticky footer node (action buttons). Omit for footer-less forms. */
  footer?: ReactNode
  children: ReactNode
}

// Same row-height contract as PageHeader's row (see the comment there).
const ROW_CLASS =
  'flex items-center gap-3 min-h-8 pointer-coarse:min-h-[44px] max-sm:min-h-12! mb-4'

export default function FormPage({ title, onClose, headerAction, hideHeaderActionOnPhone, footer, children }: FormPageProps) {
  const { t } = useTranslation('common')
  const { isMobile } = useBreakpoint()
  const keyboardInset = useKeyboardInset(true)
  const footerRef = useRef<HTMLDivElement>(null)

  // Sticky offset composition. Phones: the class pins the footer above the
  // fixed bottom nav using the shared 4.5rem + safe-area reservation
  // (bottomNavClearance.ts - MainLayout's scroll-area padding, this footer
  // and the toast layer's offset all read it). When the on-screen keyboard
  // is visible the visualViewport inset takes over via an inline style, and
  // max() composes the two: the keyboard lift never drops the nav clearance
  // and a partial keyboard never sinks below it. Above phone width there is
  // no bottom nav, so only the keyboard inset applies.
  const footerStyle = keyboardInset
    ? {
        bottom: isMobile
          ? `max(${keyboardInset}px, ${BOTTOM_NAV_CLEARANCE})`
          : `${keyboardInset}px`,
      }
    : undefined

  // Publish the footer's measured height on the document root while it
  // renders (bottomNavClearance.ts): the toast layer's phone offset
  // composes it, so a bottom toast never covers the footer's primary
  // button. A custom property is DOM truth outside React state - the same
  // shape as the font-stack applier - and the cleanup unsets it when the
  // footer (or the page) goes away, so other pages keep the bare
  // clearance. A ResizeObserver tracks content-driven height changes (a
  // pending-state button label swap) without re-render triggers.
  useEffect(() => {
    const el = footerRef.current
    if (!footer || !el) return
    const root = document.documentElement
    const publish = () => root.style.setProperty('--form-footer-height', `${el.offsetHeight}px`)
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(el)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--form-footer-height')
    }
  }, [footer])

  return (
    <div className="flex flex-col">
      <div className={ROW_CLASS}>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('pageHeader.back')}
          className={iconButtonClass}
        >
          <ChevronLeft size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
        {/* Route-focus target: the layout's route-focus hook lands here on
            navigation. tabIndex={-1} + outline-hidden is Modal's
            focused-panel shape - programmatic focus, out of tab order,
            no ring. The title wraps instead of truncating: uk/pl strings
            run ~30% longer than English and a clipped page heading is
            unreadable; the row's min-height lets it take a second line. */}
        <h1 tabIndex={-1} className="text-base font-semibold text-text min-w-0 break-words outline-hidden">{title}</h1>
        {headerAction && <div className={`ml-auto flex items-center gap-2${hideHeaderActionOnPhone ? ' max-sm:hidden' : ''}`}>{headerAction}</div>}
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto">{children}</div>
      {footer && (
        <div
          ref={footerRef}
          className={`sticky bottom-0 ${STICKY_FOOTER_PHONE_BOTTOM_CLASS} ${STICKY_FOOTER_BAND_CLASS}`}
          style={footerStyle}
        >
          {footer}
        </div>
      )}
    </div>
  )
}
