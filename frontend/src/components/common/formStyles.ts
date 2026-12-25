// Shared Tailwind class strings for form primitives, matching design/components.md
// (§3 Buttons, §4 Form Inputs). These are the single source of truth for the
// redesign's forms - audited against the spec in U1.

// Shared control height: 32px (§4 input height, matching §9 table rows), with
// a 44px floor on coarse pointers - keyed on the pointer, not viewport width,
// so tablets above `sm` keep full touch targets. Composed into every control
// that can share a row - inputs, selects, buttons, pickers - so they always align.
export const controlHeightClass = 'min-h-8 pointer-coarse:min-h-[44px]'

// §4 Standard Text Input: bg-surface, rounded-none, px-2 py-1.5, mono text-xs,
// focus = border-focus + ring-1 (not ring-2), muted placeholder, muted disabled bg.
export const inputClass =
  `w-full bg-surface border border-border rounded-none px-2 py-1.5 font-mono text-xs text-text ${controlHeightClass} ` +
  'placeholder:text-text-muted focus:border-border-focus focus:outline-hidden focus:ring-1 focus:ring-border-focus ' +
  'transition-colors disabled:bg-surface-muted disabled:opacity-50'

// Plan amount input in the budget table and cards: the standard input look at
// a fixed width, right-aligned like the figures it stands in for.
export const planInputClass =
  `w-28 bg-surface border border-border rounded-none px-2 py-1.5 font-mono text-xs tabular-nums text-right text-text ${controlHeightClass} ` +
  'placeholder:text-text-muted focus:border-border-focus focus:outline-hidden focus:ring-1 focus:ring-border-focus transition-colors'

// §4 Labels: Geist 11px, uppercase, tracking-wider, muted, 4px below.
export const labelClass = 'block text-[11px] font-medium uppercase tracking-wider text-text-muted mb-1'

// §3 Primary Button: flat, focus-visible outline (not a ring).
export const primaryButtonClass =
  'bg-primary text-white px-3 py-1.5 rounded-sm text-xs font-medium hover:bg-primary-hover transition-colors ' +
  `${controlHeightClass} ` +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ' +
  'disabled:opacity-50 disabled:cursor-not-allowed'

// Outline-destructive variant of the secondary button - footer Delete actions
// that chain into a confirm dialog (not the solid-negative confirm button).
export const destructiveButtonClass =
  'bg-surface border border-border text-negative-text px-3 py-1.5 rounded-sm text-xs font-medium hover:bg-negative-bg transition-colors ' +
  `${controlHeightClass} ` +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ' +
  'disabled:opacity-50 disabled:cursor-not-allowed'

// §3 Secondary Button.
export const secondaryButtonClass =
  'bg-surface border border-border text-text px-3 py-1.5 rounded-sm text-xs font-medium hover:bg-surface-hover transition-colors ' +
  `${controlHeightClass} ` +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ' +
  'disabled:opacity-50 disabled:cursor-not-allowed'

// §3 Solid-negative confirm button - the destructive action INSIDE a confirm
// dialog (ConfirmDialog). destructiveButtonClass above is the outline variant
// for footer actions that chain into that dialog.
export const solidNegativeButtonClass =
  'bg-negative text-white px-3 py-1.5 rounded-sm text-xs font-medium hover:bg-negative/90 transition-colors ' +
  `${controlHeightClass} ` +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ' +
  'disabled:opacity-50 disabled:cursor-not-allowed'

// Header-row icon button (back arrows, the phone-only account actions, and
// icon-only card controls): muted glyph, hover surface, focus outline, the
// shared control height and - because the button carries no text - a
// coarse-pointer width floor beside it, so the tap target stays square.
export const iconButtonClass =
  'shrink-0 flex items-center justify-center rounded-sm text-text-muted hover:text-text hover:bg-surface-hover ' +
  'transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ' +
  `${controlHeightClass} pointer-coarse:min-w-[44px]`

// Previous/next arrows beside a month, range or period label: square at the
// shared control height on every pointer, so they line up with the label.
export const stepButtonClass =
  `${iconButtonClass} min-w-8 disabled:opacity-30 disabled:cursor-not-allowed`

// Chevron move buttons that sit in adjacent pairs (reorder rows, the period
// tools): real padded hit areas - .touch-hit's expanded absolute hit area
// would overlap the neighboring button - with pointer-coarse 44px floors and
// a negative vertical margin that keeps the row height unchanged.
export const chevronButtonClass =
  'flex items-center justify-center p-1.5 rounded-none pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] pointer-coarse:-my-2 ' +
  'text-text-muted hover:text-text hover:bg-surface-hover transition-colors disabled:opacity-30 disabled:cursor-not-allowed ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

