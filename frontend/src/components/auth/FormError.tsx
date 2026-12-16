import { Link } from 'react-router-dom'

interface FormErrorAction {
  label: string
  to: string
}

interface FormErrorProps {
  /** The message to show. Backend error details arrive already translated;
   *  page fallbacks are translated at the call site. */
  message: string
  /** Optional recovery action rendered beside the message (e.g. the
   *  password-reset entry on a failed sign-in). */
  action?: FormErrorAction
}

/** Inline form-level error block replacing the old auth error toasts: it
 *  renders where the eye already is (above the submit button) and keeps the
 *  recovery path one tap away instead of behind a dismiss gesture. */
export default function FormError({ message, action }: FormErrorProps) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-sm border border-negative/30 bg-negative-bg px-3 py-2 text-xs text-negative-text"
    >
      <span className="min-w-0">{message}</span>
      {action && (
        <Link to={action.to} className="font-medium underline underline-offset-2">
          {action.label}
        </Link>
      )}
    </div>
  )
}
