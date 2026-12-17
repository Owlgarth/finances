import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, type Path } from 'react-router-dom';
import { ArrowLeft, Check, Loader2 } from 'lucide-react';
import axios from 'axios';
import { Trans, useTranslation } from 'react-i18next';
import { legalApi } from '../api/client';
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
import MainCurrencyField from '../components/currencies/MainCurrencyField';
import { useAuth } from '../contexts/AuthContext';
import { useMainCurrency } from '../hooks/useMainCurrency';
import { usePublicCurrencies } from '../hooks/usePublicCurrencies';
import { getApiErrorMessage } from '../utils/errors';
import { getRuntimeDemoMode } from '../runtimeConfig';

/** Which step of the two-step flow is showing. Every field lives at the
 *  page level and neither transition resets anything, so Back - and the
 *  taken-email bounce - keep all typed values. */
type Step = 1 | 2;

/** A server-side registration failure rendered inline. `onStep1` marks the
 *  generic cannot-complete response (most commonly a taken email), which
 *  bounces back to step 1 with recovery links; every other failure stays on
 *  step 2 above the submit button. */
interface RegisterError {
  message: string;
  onStep1: boolean;
}

/** Belt-and-braces email shape for the step-1 local check: native
 *  type=email validation usually blocks the submit first, this guards the
 *  bypass paths. */
const EMAIL_PATTERN = /^\S+@\S+\.\S+$/;

/** The message of the registration endpoint's generic 400 body: the
 *  cannot-complete sentence, translated server-side and keyed 'error'
 *  rather than 'detail'. Null for every other failure shape. */
function registerErrorBody(error: unknown): string | null {
  if (axios.isAxiosError<{ error?: unknown }>(error)) {
    const message = error.response?.data?.error;
    if (typeof message === 'string' && message !== '') return message;
  }
  return null;
}

/** The protected-route return target carried in router state (same shape
 *  Login reads): an invitation accept page sends people here to create an
 *  account first, and registration must land them back on that link.
 *  Router state is app-written but untyped - accept only an in-app path
 *  object ('/'-prefixed, not protocol-relative). */
function returnToFromState(state: unknown): Partial<Path> | null {
  if (typeof state !== 'object' || state === null) return null;
  const from = (state as { from?: unknown }).from;
  if (typeof from !== 'object' || from === null) return null;
  const { pathname } = from as { pathname?: unknown };
  if (typeof pathname !== 'string' || !pathname.startsWith('/') || pathname.startsWith('//')) return null;
  return from as Partial<Path>;
}

export default function Register() {
  const { t } = useTranslation('auth');
  const { register, isAuthenticated, isLoading } = useAuth();
  const [step, setStep] = useState<Step>(1);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // One consent line records both legal versions; the versions themselves
  // load from the legal API and gate the Next button until they arrive.
  const [acceptedLegal, setAcceptedLegal] = useState(false);
  const [termsVersion, setTermsVersion] = useState('');
  const [privacyVersion, setPrivacyVersion] = useState('');
  // The workspace name arrives prefilled with the translated default and
  // stays editable. Seeded once at mount: it is a value the user may have
  // already edited, so a mid-form language switch leaves it alone.
  const [workspaceName, setWorkspaceName] = useState(() => t('registerForm.personalWorkspaceName'));
  // Signed-out source: the public catalog hook. Main plus tapped extras,
  // seeded by the hook and serialized [main, ...extras] on submit. The hook
  // call stays at page level so the choice survives the step split.
  const { data: publicCurrencies = [] } = usePublicCurrencies();
  const { value: currencyChoice, change: setCurrencyChoice } = useMainCurrency(publicCurrencies);
  const [startWithSampleData, setStartWithSampleData] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Field-level results of the step-1 local check, shown beside their
  // fields; native validation usually blocks these submits first.
  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [registerError, setRegisterError] = useState<RegisterError | null>(null);
  const location = useLocation();
  // Where a successful registration returns to: the invitation accept page
  // that linked here (carried in router state), or the dashboard for
  // direct visits. The already-authenticated guard below owns the
  // navigation, so the value survives the whole two-step flow.
  const from = returnToFromState(location.state);

  useEffect(() => {
    const loadLegalVersions = async () => {
      try {
        const [terms, privacy] = await Promise.all([legalApi.getTerms(), legalApi.getPrivacy()]);
        setTermsVersion(terms.version);
        setPrivacyVersion(privacy.version);
      } catch {
        // Versions stay empty; the Next button remains disabled until they load.
      }
    };
    loadLegalVersions();
  }, []);

  const [stage, setStage] = useState(0);

  const panelRef = useRef<HTMLDivElement>(null);
  const submitButtonRef = useRef<HTMLButtonElement>(null);
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  // One-shot flags the effects below consume after the relevant commit: a
  // failed submit returns focus to the submit button, a step switch moves
  // it to the new step's heading. Refs (never setState) keep both effects
  // quiet under react-hooks/set-state-in-effect.
  const failedSubmitRef = useRef(false);
  const focusStepHeadingRef = useRef(false);

  // Frozen for the duration of a submit: the checkbox feeding the conditional
  // entry is unmounted by the panel swap, so the list cannot change mid-flight.
  const setupStages = startWithSampleData
    ? [
        t('setupStages.creatingAccount'),
        t('setupStages.settingUpWorkspace'),
        t('setupStages.preparingBudget'),
        t('setupStages.addingSampleData'),
        t('setupStages.finishingUp'),
      ]
    : [
        t('setupStages.creatingAccount'),
        t('setupStages.settingUpWorkspace'),
        t('setupStages.preparingBudget'),
        t('setupStages.finishingUp'),
      ];

  // Panel takeover: focus the panel (DOM mutation only) and advance the stage
  // every 1200ms while the request is in flight. setState appears ONLY inside
  // the interval callback - never synchronously in the effect body - so this
  // adds zero set-state-in-effect warnings. Stages are pure timers, identical
  // on every error path: no backend-state leak through stage count or timing.
  useEffect(() => {
    if (!isSubmitting) return;
    panelRef.current?.focus();
    const timer = setInterval(() => {
      setStage((s) => Math.min(s + 1, setupStages.length - 1));
    }, 1200);
    return () => clearInterval(timer);
  }, [isSubmitting, setupStages.length]);

  // Error restore: when isSubmitting flips back to false after a failed
  // submit, the form (and submit button) has re-committed, so the ref is live
  // again and focus lands cleanly. On success the component unmounts
  // (navigate inside AuthContext.register) and this is a harmless no-op.
  useEffect(() => {
    if (!isSubmitting && failedSubmitRef.current) {
      failedSubmitRef.current = false;
      submitButtonRef.current?.focus();
    }
  }, [isSubmitting]);

  // Step-change focus: the newly rendered step's heading takes focus so
  // keyboard and screen-reader users start each step at its title.
  useEffect(() => {
    if (focusStepHeadingRef.current) {
      focusStepHeadingRef.current = false;
      stepHeadingRef.current?.focus();
    }
  }, [step]);

  if (getRuntimeDemoMode()) {
    return <Navigate to="/login" replace />;
  }

  if (!isLoading && isAuthenticated) {
    return <Navigate to={from ?? '/'} replace />;
  }

  // Every step switch runs through here so the new heading receives focus.
  const goToStep = (next: Step) => {
    focusStepHeadingRef.current = true;
    setStep(next);
  };

  const handleNext = (e: React.FormEvent) => {
    e.preventDefault();
    const emailOk = EMAIL_PATTERN.test(email.trim());
    const passwordOk = password.length >= 8;
    setEmailError(emailOk ? null : t('registerForm.emailInvalid'));
    setPasswordError(passwordOk ? null : t('registerForm.passwordTooShort'));
    setRegisterError(null);
    if (!emailOk || !passwordOk) return;
    goToStep(2);
  };

  const handleBack = () => {
    setEmailError(null);
    setPasswordError(null);
    setRegisterError(null);
    goToStep(1);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Main is seeded at mount and every pick replaces it, so this is a
    // structural guard (matching the workspace form's): the payload below
    // always carries at least one code.
    if (!currencyChoice.main) return;

    setIsSubmitting(true);
    setStage(0);

    try {
      await register({
        email,
        password,
        workspace_name: workspaceName,
        currency_codes: [currencyChoice.main, ...currencyChoice.extras],
        start_with_sample_data: startWithSampleData,
        accepted_terms_version: termsVersion,
        accepted_privacy_version: privacyVersion,
      });
    } catch (error) {
      // The context rejects with the raw API error; it renders here. The
      // 400 is the generic cannot-complete response (most commonly a taken
      // email): bounce to step 1 keeping every typed value, and let the
      // step-change focus take over instead of the submit button's.
      const body = registerErrorBody(error);
      if (body !== null && axios.isAxiosError(error) && error.response?.status === 400) {
        setRegisterError({ message: body, onStep1: true });
        goToStep(1);
      } else {
        setRegisterError({
          message: getApiErrorMessage(error, t('registerForm.registerFailed')),
          onStep1: false,
        });
        failedSubmitRef.current = true;
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthLayout>
      {isSubmitting ? (
        <div ref={panelRef} tabIndex={-1} className="outline-hidden">
          <div className="text-center mb-8">
            <h2 className="font-sans font-semibold text-primary text-base tracking-tight">
              {t('setupPanel.title')}
            </h2>
            <p className="mt-2 text-sm text-text-muted">
              {t('setupPanel.subtitle')}
            </p>
          </div>

          {/* Static announcement, rendered once on takeover. Per-stage flips
              must NOT announce, so the step list stays outside any live
              region. */}
          <span className="sr-only" role="status" aria-live="polite">
            {t('setupPanel.statusAnnouncement')}
          </span>

          <ol className="space-y-3">
            {setupStages.map((label, index) => {
              const isComplete = index < stage;
              const isActive = index === stage;
              return (
                <li
                  key={label}
                  className={`flex items-center gap-2 text-sm ${
                    isActive ? 'text-text font-medium' : isComplete ? 'text-text font-normal' : 'text-text-muted'
                  }`}
                >
                  <div className="w-3.5 shrink-0 flex items-center justify-center">
                    {isComplete ? (
                      <Check size={14} className="text-positive" />
                    ) : isActive ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : null}
                  </div>
                  <span>{label}</span>
                </li>
              );
            })}
          </ol>
        </div>
      ) : step === 1 ? (
        <>
          <div className="text-center mb-8">
            <p className="text-xs text-text-muted">{t('registerForm.stepIndicator', { step: 1 })}</p>
            <h1
              ref={stepHeadingRef}
              tabIndex={-1}
              className="mt-1 text-base font-semibold text-text outline-hidden"
            >
              {t('registerForm.step1Title')}
            </h1>
          </div>

          <form className="space-y-6" onSubmit={handleNext}>
            <div>
              <label htmlFor="email" className={labelClass}>
                {t('registerForm.emailLabel')} <span className="text-negative">*</span>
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
              />
              {emailError && <p className="mt-1 text-xs text-negative">{emailError}</p>}
            </div>

            <PasswordField
              id="password"
              label={t('registerForm.passwordLabel')}
              value={password}
              onChange={setPassword}
              autoComplete="new-password"
              required
              minLength={8}
              hint={t('registerForm.passwordHint')}
            />
            {passwordError && <p className="mt-1 text-xs text-negative">{passwordError}</p>}

            <div className="flex items-start gap-2">
              <input
                id="accept-legal"
                type="checkbox"
                required
                checked={acceptedLegal}
                onChange={(e) => setAcceptedLegal(e.target.checked)}
                className="mt-1"
              />
              <label htmlFor="accept-legal" className="text-sm text-text-muted">
                <Trans
                  i18nKey="registerForm.acceptLegal"
                  t={t}
                  components={{
                    termsLink: <Link to="/terms" className="text-primary hover:text-primary-hover" />,
                    privacyLink: <Link to="/privacy" className="text-primary hover:text-primary-hover" />,
                  }}
                />
              </label>
            </div>

            {registerError?.onStep1 && (
              <div className="space-y-2">
                <FormError message={registerError.message} />
                <p className="text-xs text-text-muted">
                  <Trans
                    i18nKey="registerForm.takenEmailFollowUp"
                    t={t}
                    components={{
                      signInLink: <Link to="/login" className="font-medium text-primary hover:text-primary-hover" />,
                      resetLink: (
                        <Link to="/forgot-password" className="font-medium text-primary hover:text-primary-hover" />
                      ),
                    }}
                  />
                </p>
              </div>
            )}

            <div>
              <button
                type="submit"
                disabled={!acceptedLegal || !termsVersion || !privacyVersion}
                className={`w-full flex items-center justify-center ${primaryButtonClass}`}
              >
                {t('registerForm.next')}
              </button>
            </div>

            <div>
              <Link to="/login" className={`w-full flex items-center justify-center ${secondaryButtonClass}`}>
                {t('registerForm.signInButton')}
              </Link>
            </div>
          </form>
        </>
      ) : (
        <>
          {/* The back button rides beside the centered heading instead of its
              own row: step 2 must fit one phone screen (375x667) without
              scrolling, and a dedicated button row costs its full height.
              The form's group spacing tightens below 640px for the same
              reason; the desktop rhythm is unchanged. */}
          <div className="relative text-center mb-4">
            <button
              type="button"
              onClick={handleBack}
              aria-label={t('registerForm.back')}
              className={`${iconButtonClass} absolute left-0 top-0`}
            >
              <ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" />
            </button>
            <p className="text-xs text-text-muted">{t('registerForm.stepIndicator', { step: 2 })}</p>
            <h1
              ref={stepHeadingRef}
              tabIndex={-1}
              className="mt-1 text-base font-semibold text-text outline-hidden"
            >
              {t('registerForm.step2Title')}
            </h1>
          </div>

          <form className="space-y-4 max-sm:space-y-3" onSubmit={handleSubmit}>
            <MainCurrencyField
              value={currencyChoice}
              onChange={setCurrencyChoice}
              currencies={publicCurrencies}
            />

            <div>
              <label htmlFor="workspace-name" className={labelClass}>
                {t('registerForm.workspaceNameLabel')}
              </label>
              <input
                id="workspace-name"
                name="workspace-name"
                type="text"
                required
                value={workspaceName}
                onChange={(e) => setWorkspaceName(e.target.value)}
                className={inputClass}
                aria-describedby="workspace-name-hint"
              />
              <p id="workspace-name-hint" className="mt-1 text-xs text-text-muted">
                {t('registerForm.workspaceNameHint')}
              </p>
            </div>

            <div>
              <div className="flex items-start gap-2">
                <input
                  id="start-sample-data"
                  type="checkbox"
                  checked={startWithSampleData}
                  onChange={(e) => setStartWithSampleData(e.target.checked)}
                  className="mt-1"
                />
                <label htmlFor="start-sample-data" className="text-sm text-text-muted cursor-pointer">
                  {t('registerForm.sampleDataLabel')}
                </label>
              </div>
              <p className="mt-1 text-xs text-text-muted">{t('registerForm.sampleDataHint')}</p>
            </div>

            {registerError && !registerError.onStep1 && <FormError message={registerError.message} />}

            <div>
              <button
                ref={submitButtonRef}
                type="submit"
                disabled={isSubmitting}
                className={`w-full flex items-center justify-center ${primaryButtonClass}`}
              >
                {t('registerForm.submit')}
              </button>
            </div>
          </form>
        </>
      )}
    </AuthLayout>
  );
}
