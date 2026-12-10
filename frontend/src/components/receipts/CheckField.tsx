import { useRef, type MouseEvent, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { useTranslation } from 'react-i18next'

interface Props {
  /** True while the field needs a check. */
  flag: boolean
  /** Why the field is flagged: one or more complete sentences. */
  message: string
  /** Keeps the value and clears the flag. */
  onCorrect: () => void
  /** Disables the action while the field is empty or invalid: there is
   *  nothing yet to call correct. Default false. */
  correctDisabled?: boolean
  /** Id of the sentence, for the field's control to name in
   *  `aria-describedby`. Omit it when the wrapper holds no single control. */
  hintId?: string
  children: ReactNode
}

// Same chip base as PlannedStatusChip's (two consumers; hoist at the third),
// in the near-limit colors that read on an amber box.
const CHIP_CLASS =
  'inline-flex items-center px-2 py-0.5 border rounded-sm font-mono text-[10px] font-medium uppercase tracking-wider select-none ' +
  'bg-surface border-border text-warning-text'

/** The review treatment around one field: the amber box, the "Check this"
 *  chip, the sentence and "It is correct". The element tree is the same
 *  flagged or not - one div holding the chip slot, the field and the note
 *  slot - so clearing the flag while the user types only restyles the box
 *  and never remounts the field out from under their focus. */
export default function CheckField({ flag, message, onCorrect, correctDisabled = false, hintId, children }: Props) {
  const { t } = useTranslation('transactions')
  const fieldRef = useRef<HTMLDivElement>(null)
  const handleCorrect = (event: MouseEvent<HTMLButtonElement>) => {
    // A keyboard press: the action leaves with the flag, so focus moves to
    // the field it described. A pointer press leaves focus alone - on a
    // phone, focusing the input would raise the keyboard.
    if (event.detail === 0) fieldRef.current?.querySelector<HTMLElement>('input, button, [role="radio"]')?.focus()
    onCorrect()
  }
  return (
    <div className={flag ? 'rounded-sm border border-warning/40 bg-warning-bg p-3' : undefined}>
      {flag && (
        <div className="mb-2">
          <span className={CHIP_CLASS}>{t('receipts.check.checkThis')}</span>
        </div>
      )}
      <div ref={fieldRef}>{children}</div>
      {flag && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <p id={hintId} className="text-xs text-warning-text inline-flex items-center gap-1">
            <AlertTriangle size={14} strokeWidth={1.5} className="shrink-0" aria-hidden="true" />
            <span>{message}</span>
          </p>
          <button
            type="button"
            onClick={handleCorrect}
            disabled={correctDisabled}
            className="shrink-0 rounded-sm text-[13px] font-semibold text-primary hover:text-primary-hover disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus touch-hit"
          >
            {t('receipts.check.correct')}
          </button>
        </div>
      )}
    </div>
  )
}
