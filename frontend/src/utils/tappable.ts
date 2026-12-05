import type { KeyboardEvent } from 'react'

/**
 * Button semantics for tap-to-open-action-sheet rows/cards.
 * The rows are plain divs; without these props they're unreachable for
 * keyboard and screen-reader users on the touch devices they target.
 * Spread conditionally: `{...(isTouch ? tappableProps(fn) : {})}`.
 */
export function tappableProps(onTap: () => void) {
  return {
    role: 'button' as const,
    tabIndex: 0,
    onClick: onTap,
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        onTap()
      }
    },
  }
}

/**
 * A row's action buttons sit inside the clickable row: Enter and Space must
 * reach the button alone and never also open the row, so only those two keys
 * are kept from bubbling - every other key (Escape, Tab, shortcuts) still
 * travels to the page. Typed for HTMLElement so one helper serves seam divs
 * and the buttons inside them.
 */
export function stopActivationKeys(e: KeyboardEvent<HTMLElement>) {
  if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
}
