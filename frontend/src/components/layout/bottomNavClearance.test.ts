import { describe, expect, it } from 'vitest'

import {
  BOTTOM_NAV_CLEARANCE,
  BOTTOM_NAV_PAD_CLASS,
  STICKY_FOOTER_PHONE_BOTTOM_CLASS,
  TOASTER_PHONE_BOTTOM_CLASS,
} from './bottomNavClearance'

// The class utilities carry no whitespace (a class token cannot contain
// spaces), while the inline-style value form does. Deriving the class
// spellings from the reservation with spaces stripped keeps the three
// composing surfaces (MainLayout's scroll-area padding, FormPage's pinned
// footer, the toast layer's phone offset) honest: a reservation reworded in
// one constant but not the others fails these pins.
const RESERVATION = '4.5rem+env(safe-area-inset-bottom)'

describe('bottomNavClearance tokens', () => {
  it('spells one reservation identically across all three surfaces', () => {
    expect(BOTTOM_NAV_CLEARANCE.replace(/\s+/g, '')).toBe(`calc(${RESERVATION})`)
    expect(BOTTOM_NAV_PAD_CLASS).toBe(`pb-[calc(${RESERVATION})]`)
    expect(STICKY_FOOTER_PHONE_BOTTOM_CLASS).toBe(`max-sm:bottom-[calc(${RESERVATION})]`)
    expect(TOASTER_PHONE_BOTTOM_CLASS).toBe(
      `max-sm:bottom-[calc(${RESERVATION}+var(--form-footer-height,0px))]!`,
    )
  })

  it('composes the published footer height only in the toast offset', () => {
    // Only the toast layer sits above a form's sticky footer, so only its
    // offset may grow with the published footer height. The important
    // suffix beats the toast library's inline bottom; the phone prefix
    // keeps the composition off the desktop tiers.
    expect(TOASTER_PHONE_BOTTOM_CLASS).toContain('var(--form-footer-height,0px)')
    expect(TOASTER_PHONE_BOTTOM_CLASS.endsWith('!')).toBe(true)
    expect(TOASTER_PHONE_BOTTOM_CLASS.startsWith('max-sm:')).toBe(true)
    expect(BOTTOM_NAV_PAD_CLASS).not.toContain('--form-footer-height')
    expect(STICKY_FOOTER_PHONE_BOTTOM_CLASS).not.toContain('--form-footer-height')
  })
})
