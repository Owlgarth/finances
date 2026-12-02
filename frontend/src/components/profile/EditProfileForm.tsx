import { useState } from 'react'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import type { User } from '../../types'
import { authApi } from '../../api/client'
import { useAuth } from '../../contexts/AuthContext'
import { getApiErrorMessage } from '../../utils/errors'
import EmailVerificationBadge from './EmailVerificationBadge'
import PreferenceRow from './PreferenceRow'
import { controlHeightClass, inputClass } from '../common/formStyles'

interface Props {
  user: User
}

export default function EditProfileForm({ user }: Props) {
  const { t } = useTranslation('settings')
  const { updateUser } = useAuth()
  const [showChangeEmail, setShowChangeEmail] = useState(false)
  const [newEmail, setNewEmail] = useState('')
  const [password, setPassword] = useState('')
  const [isChangingEmail, setIsChangingEmail] = useState(false)

  // The name row autosaves: the PATCH resolves before the auth context gets
  // the updated user. Failures reject so the row itself shows the server
  // message; a success shows the row's Saved line, which is the feedback -
  // no toast on top of it.
  const saveFullName = async (fullName: string) => {
    const updated = await authApi.updateProfile({ full_name: fullName })
    updateUser(updated)
  }

  const handleChangeEmail = async () => {
    if (!newEmail || !password) return

    setIsChangingEmail(true)
    try {
      await authApi.requestEmailChange(password, newEmail)
      toast.success(t('editProfile.emailSent'))
      setShowChangeEmail(false)
      setNewEmail('')
      setPassword('')
    } catch (error: unknown) {
      toast.error(getApiErrorMessage(error, t('editProfile.emailFailed')))
    } finally {
      setIsChangingEmail(false)
    }
  }

  // Enter inside the change-email inputs must submit the email change (the
  // confirm button is type="button" and there is no form to submit).
  const handleEmailKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' || isChangingEmail) return
    e.preventDefault()
    handleChangeEmail()
  }

  return (
    <div>
      <PreferenceRow<string>
        value={user.full_name ?? ''}
        label={t('editProfile.fullNameLabel')}
        display={
          user.full_name ? (
            <span className="truncate">{user.full_name}</span>
          ) : (
            <span className="truncate text-text-muted">{t('editProfile.fullNamePlaceholder')}</span>
          )
        }
        renderEditor={(bag) => (
          <input
            value={bag.value}
            onChange={(e) => bag.onChange(e.target.value)}
            {...bag.inputProps} /* Enter=commit, Escape=cancel, blur=commit */
            className={inputClass}
          />
        )}
        onSave={saveFullName}
      />

      <div className="mt-4">
        <div className="flex items-center justify-between mb-2">
          <label className="block font-mono text-[9px] uppercase tracking-widest text-text-muted">
            {t('editProfile.emailLabel')}
          </label>
          <EmailVerificationBadge verified={user.email_verified} email={user.email} />
        </div>
        {/* The row wraps only when the address and the button do not fit: the address keeps its
            content size as the flex basis and breaks inside its box once it is alone on its line.
            The button stays content-sized (a stretched button centers its label) with the shared
            control height; its fine-pointer floor (32px) sits below the 36px address box, so wider
            screens keep one row. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="flex-auto min-w-0 break-words bg-surface-hover rounded-none px-3 py-2 font-mono text-sm text-text">
            {user.email}
          </span>
          {!showChangeEmail && (
            <button
              type="button"
              onClick={() => setShowChangeEmail(true)}
              className={`shrink-0 whitespace-nowrap text-sm font-medium text-primary hover:text-primary-hover ${controlHeightClass}`}
            >
              {t('editProfile.changeEmail')}
            </button>
          )}
        </div>

        {showChangeEmail && (
          <div className="mt-3 p-4 bg-surface-hover rounded-sm border border-border space-y-3">
            <input
              type="email"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              onKeyDown={handleEmailKeyDown}
              className="w-full bg-surface border border-border rounded-none px-3 py-2 font-mono text-sm text-text focus:ring-2 focus:ring-border-focus focus:outline-hidden transition-colors"
              placeholder={t('editProfile.newEmailPlaceholder')}
            />
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={handleEmailKeyDown}
              className="w-full bg-surface border border-border rounded-none px-3 py-2 font-mono text-sm text-text focus:ring-2 focus:ring-border-focus focus:outline-hidden transition-colors"
              placeholder={t('editProfile.currentPasswordPlaceholder')}
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleChangeEmail}
                disabled={isChangingEmail}
                className="bg-primary text-white px-3 py-1.5 rounded-sm text-xs font-medium hover:bg-primary-hover transition-colors disabled:opacity-50"
              >
                {isChangingEmail ? t('editProfile.confirming') : t('editProfile.confirm')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowChangeEmail(false)
                  setNewEmail('')
                  setPassword('')
                }}
                className="bg-surface border border-border text-text px-3 py-1.5 rounded-sm text-xs font-medium hover:bg-surface-hover transition-colors"
              >
                {t('editProfile.cancel')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
