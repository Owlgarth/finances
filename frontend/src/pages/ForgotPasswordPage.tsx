import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import { authApi } from '../api/client';
import { authInputClass } from '../components/common/formStyles';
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
    <div className="min-h-screen flex items-center justify-center bg-background py-12 px-4 sm:px-6 lg:px-8">
      <div className="bg-surface border border-border rounded-sm p-8 w-full max-w-md">
        <div className="text-center mb-8">
          <h2 className="font-sans font-semibold text-primary text-base tracking-tight">
            Owlgarth Finances
          </h2>
          {state === 'form' && (
            <p className="mt-2 text-sm text-text-muted">
              {t('forgotPassword.subtitle')}
            </p>
          )}
        </div>

        {state === 'form' && (
          <form className="space-y-6" onSubmit={handleSubmit}>
            <div>
              <label htmlFor="email" className="block font-mono text-[9px] uppercase tracking-widest text-text-muted mb-1">
                {t('forgotPassword.emailLabel')}
              </label>
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={authInputClass}
                placeholder={t('forgotPassword.emailPlaceholder')}
              />
            </div>

            <div>
              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-medium rounded-sm text-white bg-primary hover:bg-primary-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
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
      </div>
    </div>
  );
}
