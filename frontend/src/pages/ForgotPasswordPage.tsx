import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import AuthLayout from '../components/auth/AuthLayout';
import { inputClass, labelClass, primaryButtonClass } from '../components/common/formStyles';
import { authApi } from '../api/client';
import { useAuth } from '../contexts/AuthContext';

type State = 'form' | 'sent' | 'rateLimited';

export default function ForgotPasswordPage() {
  const { t } = useTranslation('auth');
  const { isAuthenticated, isLoading } = useAuth();
  const [email, setEmail] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [state, setState] = useState<State>('form');

  if (!isLoading && isAuthenticated) {
    return <Navigate to="/" replace />;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);

    try {
      await authApi.forgotPassword(email);
      setState('sent');
    } catch (error) {
      // The endpoint answers with the same success for every address
      // (anti-enumeration), so the confirmation also covers any other
      // failure; only the rate limit gets its own copy.
      if (axios.isAxiosError(error) && error.response?.status === 429) {
        setState('rateLimited');
      } else {
        setState('sent');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthLayout>
      {state === 'form' && (
        <>
          <div className="text-center mb-8">
            <h1 className="text-base font-semibold text-text">{t('forgotPassword.title')}</h1>
            <p className="mt-2 text-sm text-text-muted">
              {t('forgotPassword.subtitle')}
            </p>
          </div>

          <form className="space-y-6" onSubmit={handleSubmit}>
            <div>
              <label htmlFor="email" className={labelClass}>
                {t('forgotPassword.emailLabel')} <span className="text-negative">*</span>
              </label>
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={inputClass}
                placeholder={t('forgotPassword.emailPlaceholder')}
              />
            </div>

            <div>
              <button
                type="submit"
                disabled={isSubmitting}
                className={`w-full flex items-center justify-center gap-1.5 ${primaryButtonClass}`}
              >
                {isSubmitting ? (
                  <>
                    <Loader2 size={13} className="animate-spin" />
                    {t('forgotPassword.submitting')}
                  </>
                ) : (
                  t('forgotPassword.submit')
                )}
              </button>
            </div>

            <div className="text-center">
              <Link to="/login" className="text-sm text-text-muted hover:text-text">
                {t('twoFactor.backToSignIn')}
              </Link>
            </div>
          </form>
        </>
      )}

      {state === 'sent' && (
        <div className="text-center space-y-4">
          <h3 className="font-sans font-medium text-text text-sm">{t('forgotPassword.sentTitle')}</h3>
          <p className="text-sm text-text-muted">{t('forgotPassword.sentBody', { email })}</p>
          <div>
            <Link to="/login" className="font-medium text-primary hover:text-primary-hover">
              {t('twoFactor.backToSignIn')}
            </Link>
          </div>
        </div>
      )}

      {state === 'rateLimited' && (
        <div className="text-center space-y-4">
          <p className="text-sm text-text-muted">{t('forgotPassword.rateLimitedBody')}</p>
          <div>
            <Link to="/login" className="font-medium text-primary hover:text-primary-hover">
              {t('twoFactor.backToSignIn')}
            </Link>
          </div>
        </div>
      )}
    </AuthLayout>
  );
}
