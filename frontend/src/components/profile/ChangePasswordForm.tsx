import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { authApi } from '../../api/client'
import { getApiErrorMessage } from '../../utils/errors'
import { inputClass, labelClass, primaryButtonClass } from '../common/formStyles'

/** The API's own minimum; the catalog texts name the same number. */
const MIN_PASSWORD_LENGTH = 8

export default function ChangePasswordForm() {
  const { t } = useTranslation('settings')
  const [formData, setFormData] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: ''
  })
  const [error, setError] = useState('')

  const changePasswordMutation = useMutation({
    mutationFn: ({ currentPassword, newPassword }: { currentPassword: string; newPassword: string }) =>
      authApi.changePassword(currentPassword, newPassword),
    onSuccess: () => {
      toast.success(t('changePassword.success'))
      setFormData({
        currentPassword: '',
        newPassword: '',
        confirmPassword: ''
      })
    },
    // Server errors (e.g. a wrong current password) land in the form's
    // error box, not a toast that disappears.
    onError: (error) => setError(getApiErrorMessage(error, t('changePassword.failed')))
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setError('')

    if (formData.newPassword.length < MIN_PASSWORD_LENGTH) {
      setError(t('changePassword.tooShort'))
      return
    }

    if (formData.newPassword !== formData.confirmPassword) {
      setError(t('changePassword.mismatch'))
      return
    }

    changePasswordMutation.mutate({
      currentPassword: formData.currentPassword,
      newPassword: formData.newPassword
    })
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div>
        <label htmlFor="current_password" className={labelClass}>
          {t('changePassword.currentLabel')}
        </label>
        <input
          type="password"
          id="current_password"
          value={formData.currentPassword}
          onChange={(e) => setFormData({ ...formData, currentPassword: e.target.value })}
          className={inputClass}
          placeholder={t('changePassword.currentPlaceholder')}
          required
        />
      </div>

      <div>
        <label htmlFor="new_password" className={labelClass}>
          {t('changePassword.newLabel')}
        </label>
        <input
          type="password"
          id="new_password"
          value={formData.newPassword}
          onChange={(e) => setFormData({ ...formData, newPassword: e.target.value })}
          className={inputClass}
          placeholder={t('changePassword.newPlaceholder')}
          required
          minLength={MIN_PASSWORD_LENGTH}
        />
        <p className="mt-1 text-sm text-text-muted">{t('changePassword.helper')}</p>
      </div>

      <div>
        <label htmlFor="confirm_password" className={labelClass}>
          {t('changePassword.confirmLabel')}
        </label>
        <input
          type="password"
          id="confirm_password"
          value={formData.confirmPassword}
          onChange={(e) => setFormData({ ...formData, confirmPassword: e.target.value })}
          className={inputClass}
          placeholder={t('changePassword.confirmPlaceholder')}
          required
          minLength={MIN_PASSWORD_LENGTH}
        />
      </div>

      {error && (
        <div className="rounded-sm bg-negative-bg p-4">
          <div className="text-sm text-negative-text">{error}</div>
        </div>
      )}

      <div>
        <button
          type="submit"
          disabled={changePasswordMutation.isPending}
          className={primaryButtonClass}
        >
          {changePasswordMutation.isPending ? t('changePassword.submitting') : t('changePassword.submit')}
        </button>
      </div>
    </form>
  )
}
