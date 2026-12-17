import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import Select, { type SelectOption } from '../common/Select'
import { useLanguage } from '../../i18n/LanguageContext'
import registry from '../../../../backend/common/languages.json'

// One option per registry language, labeled by its native name. Registry
// display data renders verbatim - it is reference data, not UI text.
const languageOptions: SelectOption<string>[] = registry.languages.map((l) => ({
  value: l.code,
  label: l.nativeName,
}))

/** Shared shell for the public auth pages: the product wordmark above the
 *  form, the form itself as a card from 640px and frameless below it (both
 *  presentations mount the same tree, gated by sm: classes, so nothing below
 *  the breakpoint crossing can lose state), and a footer with the language
 *  picker and the legal links.
 *
 *  The footer picker switches the language locally and stores it on the
 *  device through LanguageContext.setLanguage - the same switch the signed-in
 *  menu performs for a signed-out visitor. It deliberately fires no
 *  preferences PATCH: these pages are only reachable while signed out, so
 *  there is no account to persist the choice to; the stored value rides into
 *  the next sign-in.
 *
 *  The phone presentation keeps the vertical chrome tight (page padding and
 *  the gaps around the wordmark and footer) so tall forms like the register's
 *  second step fit a small screen; from 640px the roomier rhythm applies. */
export default function AuthLayout({ children }: { children: ReactNode }) {
  const { t } = useTranslation('auth')
  const { language, setLanguage } = useLanguage()

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-background px-4 py-4 sm:px-6 sm:py-10">
      <p className="mb-4 sm:mb-8 font-sans font-semibold text-primary text-base tracking-tight text-center">
        Owlgarth Finances
      </p>
      <main className="w-full max-w-md sm:bg-surface sm:border sm:border-border sm:rounded-sm sm:p-8">
        {children}
      </main>
      <footer className="mt-4 sm:mt-8 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-text-muted">
        <div className="flex items-center gap-2">
          <span>{t('layout.language')}</span>
          {/* Pinned width so the footer holds still when a language switch
              changes the trigger label's length. */}
          <Select
            value={language}
            onChange={(code) => {
              void setLanguage(code)
            }}
            options={languageOptions}
            aria-label={t('layout.language')}
            className="w-32"
          />
        </div>
        <div className="flex items-center gap-2">
          <Link to="/privacy" className="hover:text-text">{t('loginForm.privacyLink')}</Link>
          <span aria-hidden="true">·</span>
          <Link to="/terms" className="hover:text-text">{t('loginForm.termsLink')}</Link>
        </div>
      </footer>
    </div>
  )
}
