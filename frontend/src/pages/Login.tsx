import { useState } from 'react';
import { Link, Navigate, useLocation, type Path } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { authInputClass } from '../components/common/formStyles';
import { useAuth } from '../contexts/AuthContext';
import { getRuntimeDemoMode } from '../runtimeConfig';

/** The protected-route return target carried in router state by
 *  ProtectedRoute's sign-in redirect. Router state is app-written but
 *  untyped - accept only an in-app path object ('/'-prefixed, not
 *  protocol-relative) so nothing else in the history entry can aim the
 *  post-sign-in navigation off-site. */
function returnToFromState(state: unknown): Partial<Path> | null {
  if (typeof state !== 'object' || state === null) return null;
  const from = (state as { from?: unknown }).from;
  if (typeof from !== 'object' || from === null) return null;
  const { pathname } = from as { pathname?: unknown };
  if (typeof pathname !== 'string' || !pathname.startsWith('/') || pathname.startsWith('//')) return null;
  return from as Partial<Path>;
}

/** The post-reset notice carried in router state by the reset-password
 *  page's success navigation. Router state is untyped - accept only the
 *  exact flag this app writes. */
function passwordChangedFromState(state: unknown): boolean {
  if (typeof state !== 'object' || state === null) return false;
  return (state as { passwordChanged?: unknown }).passwordChanged === true;
}

export default function Login() {
  const { t } = useTranslation('auth');
  const { login, verify2FA, isAuthenticated, isLoading } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [requires2FA, setRequires2FA] = useState(false);
  const [tempToken, setTempToken] = useState('');
  const [twoFACode, setTwoFACode] = useState('');
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const location = useLocation();
  // Where a successful sign-in returns to: the protected route that bounced
  // here (carried in router state, search string included), or the dashboard
  // for direct visits. Recomputed per render; the 2FA step is component
  // state, not navigation, so the value survives it.
  const from = returnToFromState(location.state);
  const passwordChanged = passwordChangedFromState(location.state);

  if (!isLoading && isAuthenticated) {
    return <Navigate to={from ?? '/'} replace />;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);

    try {
      const result = await login({ email, password });
      if (result?.requires_2fa && result.temp_token) {
        setRequires2FA(true);
        setTempToken(result.temp_token);
      }
    } catch {
      // Error already displayed by AuthContext
    } finally {
      setIsSubmitting(false);
    }
  };

  const handle2FAVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);

    try {
      await verify2FA(tempToken, twoFACode);
    } catch {
      // Error already displayed by AuthContext
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleBack = () => {
    setRequires2FA(false);
    setTempToken('');
    setTwoFACode('');
    setUseRecoveryCode(false);
    setIsSubmitting(false);
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background py-12 px-4 sm:px-6 lg:px-8">
      <div className="bg-surface border border-border rounded-sm p-8 w-full max-w-md">
        <div className="text-center mb-8">
          <h2 className="font-sans font-semibold text-primary text-base tracking-tight">
            Owlgarth Finances
          </h2>
          {!requires2FA ? (
            <p className="mt-2 text-sm text-text-muted">
              {t('loginForm.subtitle')}
            </p>
          ) : (
            <>
              <p className="mt-2 text-sm font-medium text-text">
                {t('twoFactor.title')}
              </p>
              <p className="mt-1 text-sm text-text-muted">
                {t('twoFactor.subtitle')}
              </p>
            </>
          )}
        </div>

        {passwordChanged && (
          <div
            role="status"
            className="mb-6 rounded-sm border border-positive/30 bg-positive-bg px-3 py-2 text-sm text-positive-text"
          >
            {t('loginForm.passwordChangedNotice')}
          </div>
        )}

        {!requires2FA ? (
          <form className="space-y-6" onSubmit={handleSubmit}>
            <div>
              <label htmlFor="email" className="block font-mono text-[9px] uppercase tracking-widest text-text-muted mb-1">
                {t('loginForm.emailLabel')}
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
                placeholder={t('loginForm.emailPlaceholder')}
              />
            </div>

            <div>
              <label htmlFor="password" className="block font-mono text-[9px] uppercase tracking-widest text-text-muted mb-1">
                {t('loginForm.passwordLabel')}
              </label>
              <input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={authInputClass}
                placeholder={t('loginForm.passwordPlaceholder')}
              />
            </div>

            <div className="text-right">
              <Link
                to="/forgot-password"
                className="text-xs font-medium text-primary hover:text-primary-hover"
              >
                {t('loginForm.forgotPasswordLink')}
              </Link>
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
                    {t('loginForm.submitting')}
                  </>
                ) : (
                  t('loginForm.submit')
                )}
              </button>
            </div>

            {!getRuntimeDemoMode() && (
              <div className="text-center">
                <Link
                  to="/register"
                  className="font-medium text-primary hover:text-primary-hover"
                >
                  {t('loginForm.registerLink')}
                </Link>
              </div>
            )}

            <div className="text-center text-xs text-text-muted">
              <Link to="/privacy" className="hover:text-text">{t('loginForm.privacyLink')}</Link>
              {' · '}
              <Link to="/terms" className="hover:text-text">{t('loginForm.termsLink')}</Link>
            </div>
          </form>
        ) : (
          <form className="space-y-6" onSubmit={handle2FAVerify}>
            <div>
              <label htmlFor="2fa-code" className="block font-mono text-[9px] uppercase tracking-widest text-text-muted mb-1">
                {useRecoveryCode ? t('twoFactor.recoveryLabel') : t('twoFactor.codeLabel')}
              </label>
              <input
                id="2fa-code"
                name="2fa-code"
                type="text"
                autoComplete="one-time-code"
                required
                value={twoFACode}
              onChange={(e) => setTwoFACode(e.target.value)}
              className={authInputClass}
              placeholder={useRecoveryCode ? 'XXXX-XXXX' : '000000'}
                maxLength={useRecoveryCode ? 9 : 6}
                autoFocus
              />
            </div>

            <div>
              <button
                type="submit"
                disabled={isSubmitting || !twoFACode}
                className="w-full flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-medium rounded-sm text-white bg-primary hover:bg-primary-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 size={13} className="animate-spin" />
                    {t('twoFactor.submitting')}
                  </>
                ) : (
                  t('twoFactor.submit')
                )}
              </button>
            </div>

            <div className="text-center space-y-2">
              <button
                type="button"
                onClick={() => {
                  setUseRecoveryCode(!useRecoveryCode);
                  setTwoFACode('');
                }}
                className="text-sm text-primary hover:text-primary-hover"
              >
                {useRecoveryCode ? t('twoFactor.useAuthenticatorCode') : t('twoFactor.useRecoveryCode')}
              </button>
              <div>
                <button
                  type="button"
                  onClick={handleBack}
                  className="text-sm text-text-muted hover:text-text"
                >
                  {t('twoFactor.backToSignIn')}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
