import { useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import { authApi } from '../api/client';
import { authInputClass } from '../components/common/formStyles';
import { useAuth } from '../contexts/AuthContext';

type State = 'form' | 'expired' | 'rateLimited' | 'error';

export default function ResetPasswordPage() {
  const { t } = useTranslation('auth');
  const navigate = useNavigate();
  const { isAuthenticated, isLoading } = useAuth();
  const [searchParams] = useSearchParams();
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // A link missing either query param is already unusable, so it opens in
  // the expired state instead of a form that can only fail.
  const [state, setState] = useState<State>(() =>
    searchParams.get('uid') && searchParams.get('token') ? 'form' : 'expired',
  );

  const uid = searchParams.get('uid');
  const token = searchParams.get('token');

  if (!isLoading && isAuthenticated) {
    return <Navigate to="/" replace />;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uid || !token) {
      setState('expired');
      return;
    }
    setIsSubmitting(true);

    try {
      await authApi.resetPassword({ uidb64: uid, token, new_password: password });
      // The token is single-use; replace keeps Back from returning to the
      // consumed link. The notice rides in router state for /login to read.
      navigate('/login', { state: { passwordChanged: true }, replace: true });
    } catch (error) {
      // The backend's 400 detail strings are never surfaced: any rejected
      // link (unknown uid, expired or reused token) gets the same copy and
      // the same recovery path.
      if (axios.isAxiosError(error) && error.response?.status === 429) {
        setState('rateLimited');
      } else if (axios.isAxiosError(error) && error.response?.status === 400) {
        setState('expired');
      } else {
        setState('error');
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
              {t('resetPassword.subtitle')}
            </p>
          )}
        </div>

        {state === 'form' && (
          <form className="space-y-6" onSubmit={handleSubmit}>
            <div>
              <label htmlFor="new-password" className="block font-mono text-[9px] uppercase tracking-widest text-text-muted mb-1">
                {t('resetPassword.newPasswordLabel')}
              </label>
              <div className="relative">
                <input
                  id="new-password"
                  name="new-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={`${authInputClass} pr-16`}
                  aria-describedby="new-password-hint"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-xs font-medium text-primary hover:text-primary-hover"
                >
                  {showPassword ? t('resetPassword.hide') : t('resetPassword.show')}
                </button>
              </div>
              <p id="new-password-hint" className="mt-1 text-xs text-text-muted">
                {t('resetPassword.passwordHint')}
              </p>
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
                    {t('resetPassword.submitting')}
                  </>
                ) : (
                  t('resetPassword.submit')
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

        {state === 'expired' && (
          <div className="text-center space-y-4">
            <h3 className="font-sans font-medium text-text text-sm">{t('shared.invalidLinkTitle')}</h3>
            <p className="text-sm text-text-muted">{t('resetPassword.expiredBody')}</p>
            <div>
              <Link to="/forgot-password" className="font-medium text-primary hover:text-primary-hover">
                {t('resetPassword.sendNewLink')}
              </Link>
            </div>
          </div>
        )}

        {state === 'rateLimited' && (
          <div className="text-center space-y-4">
            <p className="text-sm text-text-muted">{t('forgotPassword.rateLimitedBody')}</p>
            <div>
              <button
                type="button"
                onClick={() => setState('form')}
                className="font-medium text-primary hover:text-primary-hover"
              >
                {t('shared.tryAgain')}
              </button>
            </div>
          </div>
        )}

        {state === 'error' && (
          <div className="text-center space-y-4">
            <h3 className="font-sans font-medium text-text text-sm">{t('shared.somethingWentWrong')}</h3>
            <div>
              <button
                type="button"
                onClick={() => setState('form')}
                className="font-medium text-primary hover:text-primary-hover"
              >
                {t('shared.tryAgain')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
