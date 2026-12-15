import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import axios from 'axios'
import { Trans, useTranslation } from 'react-i18next'
import AuthLayout from '../components/auth/AuthLayout'
import FormError from '../components/auth/FormError'
import PasswordField from '../components/auth/PasswordField'
import { inputClass, labelClass, primaryButtonClass } from '../components/common/formStyles'
import { authApi, legalApi } from '../api/client'
import { useAuth } from '../contexts/AuthContext'
import { getApiErrorMessage } from '../utils/errors'
import { getRuntimeDemoMode } from '../runtimeConfig'

type State = 'form' | 'accepted' | 'dead' | 'rateLimited' | 'error';

/** The inline accept failure that keeps the form up. The server message
 *  renders as received (it arrives already translated); withSignIn marks
 *  the "address already has an account" reply, whose recovery is signing
 *  in and re-opening the link. */
interface AcceptError {
  message: string;
  withSignIn: boolean;
}

/** The invitation continuation carried to /login or /register in router
 *  state: the auth pages' return navigation lands back here with the same
 *  link once signed in, where the page shows a plain confirm button. */
function inviteReturnState(token: string) {
  return { from: { pathname: '/invite', search: `?token=${encodeURIComponent(token)}` } };
}

export default function AcceptInvitationPage() {
  const { t } = useTranslation('auth');
  const { isAuthenticated, isLoading } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  // One consent line records both legal versions on the new-account path;
  // the versions themselves load from the legal API and gate the submit
  // button until they arrive. The signed-in path sends the token alone.
  const [acceptedLegal, setAcceptedLegal] = useState(false);
  const [termsVersion, setTermsVersion] = useState('');
  const [privacyVersion, setPrivacyVersion] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [acceptError, setAcceptError] = useState<AcceptError | null>(null);
  // A link without its token is already unusable, so it opens in the dead
  // state instead of a form that can only fail.
  const [state, setState] = useState<State>(() => (searchParams.get('token') ? 'form' : 'dead'));

  useEffect(() => {
    const loadLegalVersions = async () => {
      try {
        const [terms, privacy] = await Promise.all([legalApi.getTerms(), legalApi.getPrivacy()]);
        setTermsVersion(terms.version);
        setPrivacyVersion(privacy.version);
      } catch {
        // Versions stay empty; the submit button remains disabled until they load.
      }
    };
    loadLegalVersions();
  }, []);

  const token = searchParams.get('token');

  // While the auth state resolves, render the bare card: a signed-in
  // visitor would otherwise see the new-address form flash before the
  // confirm view.
  if (isLoading) {
    return (
      <AuthLayout>
        <div className="min-h-8" aria-hidden="true" />
      </AuthLayout>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) {
      setState('dead');
      return;
    }
    setIsSubmitting(true);
    setAcceptError(null);

    try {
      // Anonymous: the invitation's address has no account, so the payload
      // carries the invitee's own password (name optional) plus the consent
      // versions the new account must record. Signed in: the bearer header
      // rides along and the backend attaches this account.
      await authApi.acceptInvitation(
        isAuthenticated
          ? { token }
          : {
              token,
              password,
              full_name: fullName || undefined,
              accepted_terms_version: termsVersion,
              accepted_privacy_version: privacyVersion,
            },
      );
      setState('accepted');
      // A signed-in join adds a workspace server-side, but the switcher's
      // list is cached for 5 minutes; mark it stale so the mounted query
      // refetches and the switcher lists the new workspace without a reload.
      // The anonymous path has no cached list yet (it loads at sign-in), so
      // there is nothing to refresh there. The accept itself already
      // succeeded, so the success screen must not wait on (or fail with)
      // the refetch.
      if (isAuthenticated) {
        void queryClient.invalidateQueries({ queryKey: ['workspaces'] });
      }
    } catch (error) {
      // Dead links (unknown, expired, revoked, already accepted) all answer
      // the same generic 400; branch on the stable error code, never the
      // message text (it is translated server-side).
      if (axios.isAxiosError(error) && error.response?.status === 429) {
        setState('rateLimited');
      } else if (axios.isAxiosError<{ code?: unknown }>(error) && error.response?.status === 400) {
        const code = typeof error.response?.data?.code === 'string' ? error.response.data.code : null;
        if (code === 'workspace_invitation_invalid') {
          setState('dead');
        } else {
          setAcceptError({
            message: getApiErrorMessage(error, t('acceptInvitation.failed')),
            withSignIn: code === 'workspace_invitation_account_exists',
          });
        }
      } else {
        setState('error');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthLayout>
      {state === 'form' && (
        isAuthenticated ? (
          <>
            <div className="text-center mb-8">
              <h1 className="text-base font-semibold text-text">{t('acceptInvitation.title')}</h1>
              <p className="mt-2 text-sm text-text-muted">
                {t('acceptInvitation.subtitle')}
              </p>
            </div>

            <form className="space-y-6" onSubmit={handleSubmit}>
              {acceptError && (
                <FormError message={acceptError.message} />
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
                      {t('acceptInvitation.submitting')}
                    </>
                  ) : (
                    t('acceptInvitation.submit')
                  )}
                </button>
              </div>
            </form>
          </>
        ) : getRuntimeDemoMode() ? (
          <>
            <div className="text-center mb-8">
              <h1 className="text-base font-semibold text-text">{t('acceptInvitation.title')}</h1>
              <p className="mt-2 text-sm text-text-muted">
                {t('acceptInvitation.subtitle')}
              </p>
            </div>

            <div className="text-center space-y-4">
              <p className="text-sm text-text-muted">{t('acceptInvitation.demoSignInBody')}</p>
              {token && (
                <Link to="/login" state={inviteReturnState(token)} className={`inline-block ${primaryButtonClass}`}>
                  {t('acceptInvitation.signIn')}
                </Link>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="text-center mb-8">
              <h1 className="text-base font-semibold text-text">{t('acceptInvitation.title')}</h1>
              <p className="mt-2 text-sm text-text-muted">
                {t('acceptInvitation.subtitle')}
              </p>
            </div>

            <form className="space-y-6" onSubmit={handleSubmit}>
              <div>
                <label htmlFor="full-name" className={labelClass}>
                  {t('acceptInvitation.nameLabel')}
                </label>
                <input
                  id="full-name"
                  name="full-name"
                  type="text"
                  autoComplete="name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className={inputClass}
                />
              </div>

              <PasswordField
                id="invite-password"
                label={t('acceptInvitation.passwordLabel')}
                value={password}
                onChange={setPassword}
                autoComplete="new-password"
                required
                minLength={8}
                hint={t('acceptInvitation.passwordHint')}
              />

              <div className="flex items-start gap-2">
                <input
                  id="invite-accept-legal"
                  type="checkbox"
                  required
                  checked={acceptedLegal}
                  onChange={(e) => setAcceptedLegal(e.target.checked)}
                  className="mt-1"
                />
                <label htmlFor="invite-accept-legal" className="text-sm text-text-muted">
                  <Trans
                    i18nKey="acceptInvitation.acceptLegal"
                    t={t}
                    components={{
                      termsLink: <Link to="/terms" className="text-primary hover:text-primary-hover" />,
                      privacyLink: <Link to="/privacy" className="text-primary hover:text-primary-hover" />,
                    }}
                  />
                </label>
              </div>

              {acceptError && (
                <div className="space-y-3">
                  <FormError message={acceptError.message} />
                  {acceptError.withSignIn && token && (
                    <div className="text-center">
                      <Link
                        to="/login"
                        state={inviteReturnState(token)}
                        className="text-sm font-medium text-primary hover:text-primary-hover"
                      >
                        {t('acceptInvitation.signIn')}
                      </Link>
                    </div>
                  )}
                </div>
              )}

              <div>
                <button
                  type="submit"
                  disabled={isSubmitting || !acceptedLegal || !termsVersion || !privacyVersion}
                  className={`w-full flex items-center justify-center gap-1.5 ${primaryButtonClass}`}
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 size={13} className="animate-spin" />
                      {t('acceptInvitation.submitting')}
                    </>
                  ) : (
                    t('acceptInvitation.submit')
                  )}
                </button>
              </div>

              <div className="text-center space-y-2">
                {token && (
                  <p>
                    <Link to="/login" state={inviteReturnState(token)} className="text-sm text-text-muted hover:text-text">
                      {t('acceptInvitation.signInInstead')}
                    </Link>
                  </p>
                )}
                {token && (
                  <p>
                    <Link to="/register" state={inviteReturnState(token)} className="text-sm text-text-muted hover:text-text">
                      {t('acceptInvitation.createAccount')}
                    </Link>
                  </p>
                )}
              </div>
            </form>
          </>
        )
      )}

      {state === 'accepted' && (
        <div className="text-center space-y-4">
          <h3 className="font-sans font-medium text-text text-sm">{t('acceptInvitation.successTitle')}</h3>
          <p className="text-sm text-text-muted">
            {isAuthenticated ? t('acceptInvitation.joinedBody') : t('acceptInvitation.successBody')}
          </p>
          <div>
            {isAuthenticated ? (
              <Link to="/" className={`inline-block ${primaryButtonClass}`}>
                {t('acceptInvitation.goToApp')}
              </Link>
            ) : (
              <Link to="/login" state={{ invitationAccepted: true }} className={`inline-block ${primaryButtonClass}`}>
                {t('acceptInvitation.signIn')}
              </Link>
            )}
          </div>
        </div>
      )}

      {state === 'dead' && (
        <div className="text-center space-y-4">
          <h3 className="font-sans font-medium text-text text-sm">{t('shared.invalidLinkTitle')}</h3>
          <p className="text-sm text-text-muted">{t('acceptInvitation.deadBody')}</p>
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
    </AuthLayout>
  );
}
