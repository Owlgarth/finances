import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { inputClass, labelClass } from '../common/formStyles'

interface PasswordFieldProps {
  /** Element id, shared by the label, the input and its name attribute. */
  id: string
  /** Field label, already translated at the call site. */
  label: string
  value: string
  onChange: (value: string) => void
  /** Which credential this field holds for password managers
   *  ("current-password" on sign-in, "new-password" on resets). */
  autoComplete: string
  required?: boolean
  minLength?: number
  /** Optional requirement hint rendered under the input. */
  hint?: string
}

/** Password input with the Show/Hide reveal built in, on the shared redesign
 *  control classes (44px coarse-pointer floor included). The reveal label is
 *  translated here; call sites pass the field's identity and data only. */
export default function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  required,
  minLength,
  hint,
}: PasswordFieldProps) {
  const { t } = useTranslation('auth')
  const [visible, setVisible] = useState(false)

  return (
    <div>
      <label htmlFor={id} className={labelClass}>
        {label} {required && <span className="text-negative">*</span>}
      </label>
      <div className="relative">
        <input
          id={id}
          name={id}
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          required={required}
          minLength={minLength}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`${inputClass} pr-14`}
          aria-describedby={hint ? `${id}-hint` : undefined}
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          className="absolute inset-y-0 right-0 flex items-center px-3 text-xs font-medium text-primary hover:text-primary-hover"
        >
          {visible ? t('resetPassword.hide') : t('resetPassword.show')}
        </button>
      </div>
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-text-muted">
          {hint}
        </p>
      )}
    </div>
  )
}
