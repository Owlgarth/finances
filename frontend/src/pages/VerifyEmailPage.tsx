import { useState, useEffect, useRef } from 'react'
import { useSearchParams, Link } from 'react-router-dom'
import { CircleCheck, CircleX, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { authApi, getAuthToken } from '../api/client'
import { useAuth } from '../contexts/AuthContext'
import AuthLayout from '../components/auth/AuthLayout'
import { inputClass, primaryButtonClass } from '../components/common/formStyles'

type State = 'loading' | 'success' | 'error' | 'resend' | 'resend-success' | 'resend-error'

export default function VerifyEmailPage() {
  const { t } = useTranslation('auth')
  const [searchParams] = useSearchParams()
  const [state, setState] = useState<State>('loading')
  const [resendEmail, setResendEmail] = useState('')
  const [isResending, setIsResending] = useState(false)
  const { updateUser } = useAuth()

  // Belt-and-suspenders: read updateUser through a ref so its identity never
  // re-triggers the verify effect (AuthContext memoizes it too, but this page
  // stays correct regardless).
  const updateUserRef = useRef(updateUser)
  useEffect(() => {
    updateUserRef.current = updateUser
  }, [updateUser])

  useEffect(() => {
    const verify = async () => {
      const token = searchParams.get('token')
      if (!token) {
        setState('error')
        return
      }

      try {
        await authApi.verifyEmail(token)
        // Only refresh the user context when actually logged in — an
        // anonymous visitor has no token and getCurrentUser() would 401 and
        // redirect to /login via the interceptor, hiding the success screen.
        if (getAuthToken()) {
          try {
            const updatedUser = await authApi.getCurrentUser()
            updateUserRef.current(updatedUser)
          } catch {
            // Non-critical: verification succeeded, context refresh failed
          }
        }
        setState('success')
      } catch {
        setState('error')
      }
    }

    verify()
  }, [searchParams])

  const handleResend = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!resendEmail) return

    setIsResending(true)
    try {
      await authApi.resendVerification(resendEmail)
      setState('resend-success')
    } catch {
      setState('resend-error')
    } finally {
      setIsResending(false)
    }
  }

  return (
    <AuthLayout>
      <div className="text-center">
        {state === 'loading' && (
          <div className="flex flex-col items-center gap-3">
            <div className="h-8 w-8 rounded-sm bg-primary animate-pulse" />
            <p className="text-sm text-text-muted">{t('verifyEmail.loading')}</p>
          </div>
        )}

        {state === 'success' && (
          <div className="space-y-4">
            <div className="flex justify-center">
              <CircleCheck size={16} className="text-positive" />
            </div>
            <h3 className="font-sans font-medium text-text text-sm">{t('verifyEmail.successTitle')}</h3>
            <p className="text-sm text-text-muted">{t('verifyEmail.successBody')}</p>
            <Link to="/" className={`inline-block ${primaryButtonClass}`}>
              {t('shared.goToDashboard')}
            </Link>
          </div>
        )}

        {state === 'error' && (
          <div className="space-y-4">
            <div className="flex justify-center">
              <CircleX size={16} className="text-negative" />
            </div>
            <h3 className="font-sans font-medium text-text text-sm">{t('shared.invalidLinkTitle')}</h3>
            <p className="text-sm text-text-muted">
              {t('verifyEmail.errorBody')}
            </p>
            <button
              type="button"
              onClick={() => setState('resend')}
              className="text-primary hover:text-primary-hover text-sm font-medium"
            >
              {t('verifyEmail.resendLink')}
            </button>
          </div>
        )}

        {state === 'resend' && (
          <form onSubmit={handleResend} className="space-y-4">
            <h3 className="font-sans font-medium text-text text-sm">{t('verifyEmail.resendTitle')}</h3>
            <p className="text-sm text-text-muted">{t('verifyEmail.resendBody')}</p>
            <input
              type="email"
              required
              value={resendEmail}
              onChange={(e) => setResendEmail(e.target.value)}
              className={inputClass}
              placeholder={t('verifyEmail.resendPlaceholder')}
            />
            <button
              type="submit"
              disabled={isResending}
              className={`w-full flex items-center justify-center gap-1.5 ${primaryButtonClass}`}
            >
              {isResending ? (
                <>
                  <Loader2 size={13} className="animate-spin" />
                  {t('verifyEmail.sending')}
                </>
              ) : (
                t('verifyEmail.sendButton')
              )}
            </button>
          </form>
        )}

        {state === 'resend-success' && (
          <div className="space-y-4">
            <div className="flex justify-center">
              <CircleCheck size={16} className="text-positive" />
            </div>
            <h3 className="font-sans font-medium text-text text-sm">{t('verifyEmail.resendSuccessTitle')}</h3>
            <p className="text-sm text-text-muted">
              {t('verifyEmail.resendSuccessBody')}
            </p>
          </div>
        )}

        {state === 'resend-error' && (
          <div className="space-y-4">
            <div className="flex justify-center">
              <CircleX size={16} className="text-negative" />
            </div>
            <h3 className="font-sans font-medium text-text text-sm">{t('shared.somethingWentWrong')}</h3>
            <p className="text-sm text-text-muted">
              {t('verifyEmail.resendErrorBody')}
            </p>
            <button
              type="button"
              onClick={() => setState('resend')}
              className="text-primary hover:text-primary-hover text-sm font-medium"
            >
              {t('shared.tryAgain')}
            </button>
          </div>
        )}
      </div>
    </AuthLayout>
  )
}
