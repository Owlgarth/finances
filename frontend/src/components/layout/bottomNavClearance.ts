/**
 * The phone bottom reservation the fixed bottom nav costs (4.5rem plus the
 * safe-area inset). Three surfaces compose it and must never drift apart:
 * MainLayout pads its scroll area by it, FormPage pins its sticky footer
 * above it, and the toast layer's phone offset clears both. FormPage
 * additionally publishes its sticky footer's measured height as the
 * --form-footer-height custom property on the document root while a footer
 * renders; the toast layer composes that too, so a toast never covers the
 * footer's primary button. Pages without a footer leave the property unset
 * and the var() fallback keeps the bare clearance.
 *
 * Tailwind's scanner only sees complete class-name tokens, so each class
 * spelling lives here as a whole literal and call sites spread the
 * constants - rewording the reservation is a one-file edit.
 */

/** Value form for inline styles (FormPage's keyboard-inset max()). */
export const BOTTOM_NAV_CLEARANCE = 'calc(4.5rem + env(safe-area-inset-bottom))'

/** MainLayout's scroll-area padding (mobile-first; sm:pb-6 overrides it). */
export const BOTTOM_NAV_PAD_CLASS = 'pb-[calc(4.5rem+env(safe-area-inset-bottom))]'

/** FormPage's sticky footer pin (phones; plain bottom-0 rules above sm). */
export const STICKY_FOOTER_PHONE_BOTTOM_CLASS = 'max-sm:bottom-[calc(4.5rem+env(safe-area-inset-bottom))]'

/** Paint shared by the sticky form footers: the page color, a top hairline,
 *  and a filler strip under the band. The footer pins above the scroll
 *  area's bottom padding, so without the filler page content shows in the
 *  gap below it. */
export const STICKY_FOOTER_BAND_CLASS =
  'z-10 bg-background border-t border-border py-3 after:absolute after:inset-x-0 after:top-full after:h-6 after:bg-background'

/** Toast layer's phone offset, composed with FormPage's published footer
 *  height; the important suffix beats the toast library's inline bottom. */
export const TOASTER_PHONE_BOTTOM_CLASS =
  'max-sm:bottom-[calc(4.5rem+env(safe-area-inset-bottom)+var(--form-footer-height,0px))]!'
