import { useRef, type KeyboardEvent, type ReactNode } from 'react'

export type SegmentTone = 'primary' | 'positive'

/** Active-state tone for options that do not set one (SegmentOption.tone's
 *  documented default). Authored literal, hence module-level UPPER_SNAKE. */
const DEFAULT_TONE: SegmentTone = 'primary'

export interface SegmentOption<T extends string | number> {
  value: T
  label: ReactNode
  /** Active-state color. Defaults to 'primary'. Use 'positive' for Income. */
  tone?: SegmentTone
}

export interface SegmentedControlProps<T extends string | number> {
  /** Currently selected value (controlled only, matching Switch.tsx). */
  value: T
  onChange: (value: T) => void
  /** Two or more mutually exclusive options. */
  options: SegmentOption<T>[] | readonly SegmentOption<T>[]
  /** Accessible group label, e.g. "Transaction type". Required. */
  'aria-label': string
  /** Ids of elements that describe the group, read after its label. */
  'aria-describedby'?: string
  /** Disable the whole control. */
  disabled?: boolean
  /** Layout pass-through (do not use to override tokens). */
  className?: string
}

export default function SegmentedControl<T extends string | number>({
  value,
  onChange,
  options,
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedBy,
  disabled = false,
  className,
}: SegmentedControlProps<T>) {
  const segRefs = useRef<(HTMLButtonElement | null)[]>([])

  function selectAndFocus(i: number) {
    onChange(options[i].value)
    segRefs.current[i]?.focus()
  }

  function handleKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const count = options.length
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        e.preventDefault()
        selectAndFocus(((index + 1) % count + count) % count)
        break
      case 'ArrowLeft':
      case 'ArrowUp':
        e.preventDefault()
        selectAndFocus(((index - 1) % count + count) % count)
        break
      case 'Home':
        e.preventDefault()
        selectAndFocus(0)
        break
      case 'End':
        e.preventDefault()
        selectAndFocus(count - 1)
        break
      case 'Enter':
      case ' ':
        e.preventDefault()
        onChange(options[index].value)
        break
      default:
        break
    }
  }

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      aria-disabled={disabled || undefined}
      className={
        'flex border border-border rounded-none overflow-hidden ' +
        (disabled ? 'opacity-50 cursor-not-allowed ' : '') +
        (className ?? '')
      }
    >
      {options.map((opt, i) => {
        const selected = opt.value === value
        const tone = opt.tone ?? DEFAULT_TONE
        // The keyboard-focus ring draws inside the segment (-outline-offset-2):
        // the container clips at its own edge, so an outset ring would be cut
        // off. A focused active segment adds a 4px surface-colored inner band
        // for that ring to ride on: the primary fill is the same ink as the
        // ring color, and the positive fill sits too close to it in dark
        // mode - without the band the ring would vanish into the fill.
        //
        // Touch floors: the viewport-keyed half covers phones (any pointer),
        // the pointer-keyed half extends the 44px floor to touch tablets
        // above 640px. Fine pointers keep the compact py-1.5 height - the
        // full control-height constant is deliberately not interpolated,
        // since its 32px fine base would grow the control at every width.
        return (
          <button
            key={String(opt.value)}
            ref={(el) => {
              segRefs.current[i] = el
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(opt.value)}
            onKeyDown={(e) => handleKeyDown(e, i)}
            className={
              'flex-1 px-3 max-sm:px-2 sm:whitespace-nowrap py-1.5 max-sm:min-h-[44px] pointer-coarse:min-h-[44px] text-xs font-medium transition-colors ' +
              'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus ' +
              (selected
                ? tone === 'positive'
                  ? 'bg-positive text-white focus-visible:border-4 focus-visible:border-surface '
                  : 'bg-primary text-white focus-visible:border-4 focus-visible:border-surface '
                : 'bg-surface text-text-muted hover:text-text hover:bg-surface-hover ') +
              (i > 0 ? 'border-l border-border ' : '')
            }
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}
