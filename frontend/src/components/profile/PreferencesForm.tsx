import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { UserPreferences } from '../../types'
import Select from '../common/Select'
import { useLanguage } from '../../i18n/LanguageContext'
import registry from '../../../../backend/common/languages.json'
import fontsRegistry from '../../../../backend/common/fonts.json'

// Font options derive from the shared backend registry - the same source the
// API validates font codes against. Font names are proper nouns - they stay
// untranslated in every UI language.
const FONT_OPTIONS = fontsRegistry.fonts.map((f) => ({ value: f.code, label: f.label }))

// Registry-driven options are DATA, not translations: language labels are
// each language's nativeName (every language names itself in its own script)
// and number-format labels are locale-neutral samples. Never wrap either in t().
const LANGUAGE_OPTIONS = registry.languages.map((l) => ({ value: l.code, label: l.nativeName }))
const NUMBER_FORMAT_OPTIONS = registry.numberFormats.map((f) => ({ value: f.code, label: f.label }))

// The values 1-7 are API enum values - untranslated; only the labels resolve
// through t() where it is in scope (inside the component).
const WEEKDAY_KEYS = [1, 2, 3, 4, 5, 6, 7] as const
const WEEKDAY_NAMES = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const

interface Props {
  preferences: UserPreferences | null
  onSubmit: (data: {
    calendar_start_day: number
    font_family: string
    language: string
    number_format: string
  }) => void
  isLoading: boolean
}

export default function PreferencesForm({ preferences, onSubmit, isLoading }: Props) {
  const { t } = useTranslation('settings')
  const { language } = useLanguage()
  // The three server-owned fields start from the saved values, normalized the
  // same way the adjust below normalizes them. The initializer is what makes
  // a mount with the preferences already loaded show them: the adjust's latch
  // starts equal to the prop, so it never fires on that mount. Without it the
  // form opens on the defaults, and a Save then writes the defaults back over
  // the saved values.
  const [calendarStartDay, setCalendarStartDay] = useState(preferences?.calendar_start_day ?? 7)
  const [fontFamily, setFontFamily] = useState(() =>
    preferences && fontsRegistry.fonts.some((f) => f.code === preferences.font_family)
      ? preferences.font_family
      : fontsRegistry.defaultFont,
  )
  // The Language field is the one exception: it shows the language IN EFFECT,
  // never the saved value on its own (see the language latch below).
  const [selectedLanguage, setSelectedLanguage] = useState(language)
  const [numberFormat, setNumberFormat] = useState(preferences?.number_format || registry.defaultNumberFormat)

  // Re-seed the three server-owned fields when the preferences OBJECT changes
  // (render-adjust): the initial null -> object load when the form mounted
  // before the query resolved, and any later identity change (a post-save
  // refetch). A mount with the preferences already loaded is the initializer's
  // job above. The Language field is not seeded here.
  const [prevPreferences, setPrevPreferences] = useState(preferences)
  if (preferences !== prevPreferences) {
    setPrevPreferences(preferences)
    if (preferences) {
      setCalendarStartDay(preferences.calendar_start_day)
      setFontFamily(
        fontsRegistry.fonts.some((f) => f.code === preferences.font_family)
          ? preferences.font_family
          : fontsRegistry.defaultFont,
      )
      setNumberFormat(preferences.number_format || registry.defaultNumberFormat)
    }
  }

  // The Language field shows the language IN EFFECT: the provider's value is
  // the saved preference once the server-wins application ran, or a language
  // picked from the account menu this session (an optimistic switch whose save
  // may have failed), so the two screens can never disagree. The initializer
  // covers the mount; the adjust covers a later switch while the form is
  // open. Loop-safe: the latch lands on the value that disproves its guard.
  const [prevLanguage, setPrevLanguage] = useState(language)
  if (language !== prevLanguage) {
    setPrevLanguage(language)
    setSelectedLanguage(language)
  }

  const weekdayOptions = WEEKDAY_KEYS.map((d) => ({
    value: d,
    label: t(`weekdays.${WEEKDAY_NAMES[d - 1]}`),
  }))

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    onSubmit({
      calendar_start_day: calendarStartDay,
      font_family: fontFamily,
      language: selectedLanguage,
      number_format: numberFormat,
    })
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div>
        <label htmlFor="font_family" className="block font-mono text-[9px] uppercase tracking-widest text-text-muted mb-2">
          {t('preferences.fontLabel')}
        </label>
        <p className="text-sm text-text-muted mb-3">
          {t('preferences.fontHelper')}
        </p>
        <Select
          id="font_family"
          value={fontFamily}
          onChange={(v) => setFontFamily(v)}
          options={FONT_OPTIONS}
          aria-label={t('preferences.fontAria')}
          className="w-full"
        />
      </div>

      <div>
        <label htmlFor="calendar_start_day" className="block font-mono text-[9px] uppercase tracking-widest text-text-muted mb-2">
          {t('preferences.weekLabel')}
        </label>
        <p className="text-sm text-text-muted mb-3">
          {t('preferences.weekHelper')}
        </p>
        <Select
          id="calendar_start_day"
          value={calendarStartDay}
          onChange={(v) => setCalendarStartDay(v)}
          options={weekdayOptions}
          aria-label={t('preferences.weekAria')}
          className="w-full"
        />
      </div>

      <div>
        <label htmlFor="language" className="block font-mono text-[9px] uppercase tracking-widest text-text-muted mb-2">
          {t('preferences.languageLabel')}
        </label>
        <p className="text-sm text-text-muted mb-3">{t('preferences.languageHelper')}</p>
        <Select
          id="language"
          value={selectedLanguage}
          onChange={(v) => setSelectedLanguage(v)}
          options={LANGUAGE_OPTIONS}
          aria-label={t('preferences.languageAria')}
          className="w-full"
        />
      </div>

      <div>
        <label htmlFor="number_format" className="block font-mono text-[9px] uppercase tracking-widest text-text-muted mb-2">
          {t('preferences.numberFormatLabel')}
        </label>
        <p className="text-sm text-text-muted mb-3">{t('preferences.numberFormatHelper')}</p>
        <Select
          id="number_format"
          value={numberFormat}
          onChange={(v) => setNumberFormat(v)}
          options={NUMBER_FORMAT_OPTIONS}
          aria-label={t('preferences.numberFormatAria')}
          className="w-full"
        />
      </div>

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={isLoading}
          className="bg-primary text-white px-3 py-1.5 rounded-sm text-xs font-medium hover:bg-primary-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isLoading ? t('preferences.saving') : t('preferences.save')}
        </button>
      </div>
    </form>
  )
}
