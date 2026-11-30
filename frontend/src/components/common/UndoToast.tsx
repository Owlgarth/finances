import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

interface Props {
  /** The toast sentence. */
  message: ReactNode
  /** Runs when the button is pressed. The caller dismisses the toast it raised. */
  onUndo: () => void
}

/** A toast message with one inline Undo button: the affordance of a reversible
 *  action (delete, archive). The label translates internally through the common
 *  namespace (undo), so consumers need no t() wiring of their own. The caller
 *  raises the toast, keeps its id and dismisses it when the action runs. */
export default function UndoToast({ message, onUndo }: Props) {
  const { t } = useTranslation('common')
  return (
    <span className="flex items-center">
      <span>{message}</span>
      {/* Part of the message ReactNode, not a custom toast component:
          this library has no action option - the default toast skin,
          position, and the app-level Toaster all stay. */}
      <button
        type="button"
        onClick={onUndo}
        className="ml-3 shrink-0 rounded-sm text-[13px] font-semibold text-primary hover:text-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus touch-hit"
      >
        {t('undo')}
      </button>
    </span>
  )
}
