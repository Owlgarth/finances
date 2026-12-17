export interface ToastActionItem {
  /** The button label - arrives already translated. */
  label: string
  onClick: () => void
}

interface ToastActionsProps {
  /** One entry per button, in display order. */
  actions: ToastActionItem[]
}

/** The inline action button(s) of a toast message - Undo, Switch back,
 *  Check, Open transaction. The toast library has no action option, so the
 *  buttons ride inside the message ReactNode and the default toast skin,
 *  position and app-level Toaster all stay; the caller keeps the toast id
 *  and dismisses it when an action runs. One component renders every toast
 *  action so the button styling cannot drift between copies, and touch-hit
 *  keeps the tap area at the 44px floor on a coarse pointer while the
 *  button stays visually small (index.css). This component renders no text
 *  of its own. */
export default function ToastActions({ actions }: ToastActionsProps) {
  return (
    <>
      {/* Keyed by position, not label: two actions of one toast can share a
          label, and this list is fixed per toast (never reordered). */}
      {actions.map((action, index) => (
        <button
          key={index}
          type="button"
          onClick={action.onClick}
          className="ml-3 shrink-0 rounded-sm text-[13px] font-semibold text-primary hover:text-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus touch-hit"
        >
          {action.label}
        </button>
      ))}
    </>
  )
}
