import { useState } from 'react';
import { Link, Navigate, useLocation, type Path } from 'react-router-dom';
import { ArrowLeft, Loader2 } from 'lucide-react';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import AuthLayout from '../components/auth/AuthLayout';
import FormError from '../components/auth/FormError';
import PasswordField from '../components/auth/PasswordField';
import {
  iconButtonClass,
  inputClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '../components/common/formStyles';
import { useAuth } from '../contexts/AuthContext';
import { useUserPreferences } from '../contexts/UserPreferencesContext';
import { START_PAGE_PATHS } from '../utils/startPage';
import { getApiErrorMessage } from '../utils/errors';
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

/** The account-created notice carried in router state by the invitation
 *  accept page's sign-in link. Router state is untyped - accept only the
 *  exact flag this app writes. */
function invitationAcceptedFromState(state: unknown): boolean {
  if (typeof state !== 'object' || state === null) return false;
  return (state as { invitationAccepted?: unknown }).invitationAccepted === true;
}

/** The inline sign-in error plus its recovery affordance: the rate-limit
 *  copy stands alone, every other failure is most likely a wrong password
 *  and carries the password-reset entry. */
interface SignInError {
  message: string;
  withForgotPasswordLink: boolean;
}

export default function Login() {
  const { t } = useTranslation('auth');
  const { login, verify2FA, isAuthenticated, isLoading } = useAuth();
  const { preferences, isLoading: isLoadingPreferences } = useUserPreferences();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [requires2FA, setRequires2FA] = useState(false);
  const [tempToken, setTempToken] = useState('');
  const [twoFACode, setTwoFACode] = useState('');
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [signInError, setSignInError] = useState<SignInError | null>(null);
  const [twoFAError, setTwoFAError] = useState<string | null>(null);
  const location = useLocation();
  // Where a successful sign-in returns to: the protected route that bounced
  // here (carried in router state, search string included), or the dashboard
  // for direct visits. Recomputed per render; the 2FA step is component
  // state, not navigation, so the value survives it.
  const from = returnToFromState(location.state);
  const passwordChanged = passwordChangedFromState(location.state);
  const invitationAccepted = invitationAcceptedFromState(location.state);

  // The landing waits for the preferences query: the stored start page
  // decides where a sign-in with no return target lands, and navigating
  // before the query resolves would send a non-Home user to Home first.
  // A protected-route return target keeps winning over the start page.
  if (!isLoading && isAuthenticated && !isLoadingPreferences) {
    return <Navigate to={from ?? START_PAGE_PATHS[preferences?.start_page ?? 'home']} replace />;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setSignInError(null);

    try {
      const result = await login({ email, password });
      if (result?.requires_2fa && result.temp_token) {
        setRequires2FA(true);
        setTempToken(result.temp_token);
      }
    } catch (error) {
      // The context rejects with the raw API error; it renders here, above
      // the submit button, instead of a toast.
      if (axios.isAxiosError(error) && error.response?.status === 429) {
        setSignInError({ message: t('loginForm.rateLimitedBody'), withForgotPasswordLink: false });
      } else {
        setSignInError({
          message: getApiErrorMessage(error, t('loginForm.loginFailed')),
          withForgotPasswordLink: true,
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // Verifies the two-factor step. The code field calls this directly once the
  // full six-digit code is in - the sixth keystroke and a pasted complete code
  // both land here - while the recovery-code path stays manual, since its
  // codes vary in length. Takes the code as an argument so the auto-submit
  // never reads the not-yet-committed state.
  const handle2FAVerify = async (code: string) => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setTwoFAError(null);

    try {
      await verify2FA(tempToken, code);
    } catch (error) {
      setTwoFAError(getApiErrorMessage(error, t('twoFactor.verificationFailed')));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handle2FAFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void handle2FAVerify(twoFACode);
  };

  const handleCodeChange = (value: string) => {
    setTwoFACode(value);
    if (!useRecoveryCode && value.length === 6) {
      void handle2FAVerify(value);
    }
  };

  const handleBack = () => {
    setRequires2FA(false);
    setTempToken('');
    setTwoFACode('');
    setUseRecoveryCode(false);
    setIsSubmitting(false);
    setTwoFAError(null);
  };

  return (
    <AuthLayout>
      {passwordChanged && (
        <div
          role="status"
          className="mb-6 rounded-sm border border-positive/30 bg-positive-bg px-3 py-2 text-sm text-positive-text"
        >
          {t('loginForm.passwordChangedNotice')}
        </div>
      )}

      {invitationAccepted && (
        <div
          role="status"
          className="mb-6 rounded-sm border border-positive/30 bg-positive-bg px-3 py-2 text-sm text-positive-text"
        >
          {t('loginForm.invitationAcceptedNotice')}
        </div>
      )}

      {!requires2FA ? (
        <>
          <div className="text-center mb-8">
            <h1 className="text-base font-semibold text-text">{t('loginForm.title')}</h1>
            <p className="mt-2 text-sm text-text-muted">
              {t('loginForm.subtitle')}
            </p>
          </div>

          <form className="space-y-6" onSubmit={handleSubmit}>
            <div>
              <label htmlFor="email" className={labelClass}>
                {t('loginForm.emailLabel')} <span className="text-negative">*</span>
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
                placeholder={t('loginForm.emailPlaceholder')}
              />
            </div>

            <PasswordField
              id="password"
              label={t('loginForm.passwordLabel')}
              value={password}
              onChange={setPassword}
              autoComplete="current-password"
              required
            />

            <div className="text-right">
              <Link
                to="/forgot-password"
                className="text-xs font-medium text-primary hover:text-primary-hover"
              >
                {t('loginForm.forgotPasswordLink')}
              </Link>
            </div>

            {signInError && (
              <FormError
                message={signInError.message}
                action={
                  signInError.withForgotPasswordLink
                    ? { label: t('loginForm.forgotPasswordLink'), to: '/forgot-password' }
                    : undefined
                }
              />
            )}

            <div>
              <button
                type="submit"
                disabled={isSubmitting}
                className={`w-full flex items-center justify-center gap-1.5 ${primaryButtonClass}`}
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
              <div>
                <Link
                  to="/register"
                  className={`w-full flex items-center justify-center ${secondaryButtonClass}`}
                >
                  {t('loginForm.createAccount')}
                </Link>
              </div>
            )}
          </form>
        </>
      ) : (
        <>
          <div className="mb-2">
            <button
              type="button"
              onClick={handleBack}
              aria-label={t('twoFactor.backToSignIn')}
              className={iconButtonClass}
            >
              <ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
          <div className="text-center mb-8">
            <h1 className="text-base font-semibold text-text">{t('twoFactor.title')}</h1>
            <p className="mt-1 text-sm text-text-muted">
              {t('twoFactor.subtitle')}
            </p>
          </div>

          <form className="space-y-6" onSubmit={handle2FAFormSubmit}>
            <div>
              <label htmlFor="2fa-code" className={labelClass}>
                {useRecoveryCode ? t('twoFactor.recoveryLabel') : t('twoFactor.codeLabel')} <span className="text-negative">*</span>
              </label>
              <input
                id="2fa-code"
                name="2fa-code"
                type="text"
                autoComplete="one-time-code"
                required
                value={twoFACode}
                onChange={(e) => handleCodeChange(e.target.value)}
                className={inputClass}
                placeholder={useRecoveryCode ? 'XXXX-XXXX' : '000000'}
                maxLength={useRecoveryCode ? 9 : 6}
                inputMode={useRecoveryCode ? undefined : 'numeric'}
                pattern={useRecoveryCode ? undefined : '[0-9]*'}
                autoFocus
              />
            </div>

            {twoFAError && <FormError message={twoFAError} />}

            <div>
              <button
                type="submit"
                disabled={isSubmitting || !twoFACode}
                className={`w-full flex items-center justify-center gap-1.5 ${primaryButtonClass}`}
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

            <div className="text-center">
              <button
                type="button"
                onClick={() => {
                  setUseRecoveryCode(!useRecoveryCode);
                  setTwoFACode('');
                  setTwoFAError(null);
                }}
                className="text-sm text-primary hover:text-primary-hover"
              >
                {useRecoveryCode ? t('twoFactor.useAuthenticatorCode') : t('twoFactor.useRecoveryCode')}
              </button>
            </div>
          </form>
        </>
      )}
    </AuthLayout>
  );
}
