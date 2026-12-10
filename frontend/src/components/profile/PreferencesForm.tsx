import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { authApi } from '../../api/client'
import { useUserPreferences } from '../../contexts/UserPreferencesContext'
import { useLanguage } from '../../i18n/LanguageContext'
import registry from '../../../../backend/common/languages.json'
import fontsRegistry from '../../../../backend/common/fonts.json'
import type { UserPreferences } from '../../types'
import type { SelectOption } from '../common/Select'
import PreferenceRow, { choiceEditor } from './PreferenceRow'
import LocalSettingsSection from './LocalSettingsSection'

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

// Theme and density mode labels are catalog keys: module scope holds keys,
// never translated text; the labels resolve through t() in the component.
const THEME_KEYS = [
  { value: 'system', labelKey: 'preferences.themeSystem' },
  { value: 'light', labelKey: 'preferences.themeLight' },
  { value: 'dark', labelKey: 'preferences.themeDark' },
] as const

const DENSITY_KEYS = [
  { value: 'comfortable', labelKey: 'preferences.densityComfortable' },
  { value: 'compact', labelKey: 'preferences.densityCompact' },
] as const

const START_PAGE_KEYS = [
  { value: 'home', labelKey: 'preferences.startPageHome' },
  { value: 'activity', labelKey: 'preferences.startPageActivity' },
  { value: 'budget', labelKey: 'preferences.startPageBudget' },
] as const

// Catalog key of one option value, looked up in the same key array that
// feeds the row's options. Keep in sync with labelKeyFor in
// components/settings/WorkspaceDefaultsSection.tsx (byte-equivalent copy;
// the third consumer is the extraction trigger).
function labelKeyFor<T extends string, K extends string>(
  keys: ReadonlyArray<{ readonly value: T; readonly labelKey: K }>,
  value: T,
): K {
  return keys.find((o) => o.value === value)!.labelKey
}

// The client's own payload shape: one facet per save.
type PreferencesPatch = Parameters<typeof authApi.updatePreferences>[0]

/** The Preferences section body: one autosaving row per account preference,
 *  with the browser-local settings mounted below them under their own
 *  heading. */
export default function PreferencesForm() {
  const { t } = useTranslation('settings')
  const { language, setLanguage } = useLanguage()
  const { preferences } = useUserPreferences()
  const queryClient = useQueryClient()

  // Every row resolves only after the cache can serve the new value: the
  // PATCH response lands in ['user-preferences'] first (every observer sees
  // it on the next render), then the refetch runs to completion before this
  // promise resolves. LanguageContext's server-wins effect picks language and
  // number-format changes up from the same entry - no extra wiring here.
  const savePreference = async (patch: PreferencesPatch) => {
    const updated = await authApi.updatePreferences(patch)
    queryClient.setQueryData(['user-preferences'], updated)
    await queryClient.invalidateQueries({ queryKey: ['user-preferences'] })
  }

  if (!preferences) return null

  // Registry-backed fields clamp stored codes that match no option (a stale
  // or empty code) to the registry default - Select renders a blank trigger
  // for a value that matches no option.
  const fontFamily = fontsRegistry.fonts.some((f) => f.code === preferences.font_family)
    ? preferences.font_family
    : fontsRegistry.defaultFont
  const numberFormat = preferences.number_format || registry.defaultNumberFormat

  const themeOptions = THEME_KEYS.map((o) => ({ value: o.value, label: t(o.labelKey) }))
  const densityOptions = DENSITY_KEYS.map((o) => ({ value: o.value, label: t(o.labelKey) }))
  const startPageOptions = START_PAGE_KEYS.map((o) => ({ value: o.value, label: t(o.labelKey) }))
  // Widened to plain number: the row's generic works over the wire type
  // (calendar_start_day is a number), not the option-array literal union.
  const weekdayOptions: SelectOption<number>[] = WEEKDAY_KEYS.map((d) => ({
    value: d,
    label: t(`weekdays.${WEEKDAY_NAMES[d - 1]}`),
  }))

  return (
    <div>
      <div className="divide-y divide-border">
        {/* The language row follows LanguageModal: the local switch lands
            first (the display always shows the language in effect), then the
            PATCH persists it. Its option labels stay the registry's native
            names - data, never translated. */}
        <PreferenceRow<string>
          value={language}
          label={t('preferences.languageLabel')}
          display={
            <span className="truncate">
              {registry.languages.find((l) => l.code === language)?.nativeName ?? language}
            </span>
          }
          renderEditor={choiceEditor(LANGUAGE_OPTIONS, t('preferences.languageAria'))}
          onSave={async (code) => {
            await setLanguage(code)
            await savePreference({ language: code })
          }}
        />

        {/* The theme row saves the preference; applying it to the page is the
            account-menu row's job (this phase saves only). */}
        <PreferenceRow<UserPreferences['theme']>
          value={preferences.theme}
          label={t('preferences.themeLabel')}
          display={<span className="truncate">{t(labelKeyFor(THEME_KEYS, preferences.theme))}</span>}
          renderEditor={choiceEditor(themeOptions, t('preferences.themeAria'))}
          onSave={(theme) => savePreference({ theme })}
        />

        <PreferenceRow<string>
          value={numberFormat}
          label={t('preferences.numberFormatLabel')}
          display={
            <span className="truncate">
              {NUMBER_FORMAT_OPTIONS.find((o) => o.value === numberFormat)?.label ?? numberFormat}
            </span>
          }
          renderEditor={choiceEditor(NUMBER_FORMAT_OPTIONS, t('preferences.numberFormatAria'))}
          onSave={(format) => savePreference({ number_format: format })}
        />

        <PreferenceRow<number>
          value={preferences.calendar_start_day}
          label={t('preferences.weekLabel')}
          display={
            <span className="truncate">
              {t(`weekdays.${WEEKDAY_NAMES[preferences.calendar_start_day - 1]}`)}
            </span>
          }
          renderEditor={choiceEditor(weekdayOptions, t('preferences.weekAria'))}
          onSave={(day) => savePreference({ calendar_start_day: day })}
        />

        <PreferenceRow<string>
          value={fontFamily}
          label={t('preferences.fontLabel')}
          display={
            <span className="truncate">
              {FONT_OPTIONS.find((o) => o.value === fontFamily)?.label ?? fontFamily}
            </span>
          }
          renderEditor={choiceEditor(FONT_OPTIONS, t('preferences.fontAria'))}
          onSave={(font) => savePreference({ font_family: font })}
        />

        <PreferenceRow<UserPreferences['density']>
          value={preferences.density}
          label={t('preferences.densityLabel')}
          display={<span className="truncate">{t(labelKeyFor(DENSITY_KEYS, preferences.density))}</span>}
          renderEditor={choiceEditor(densityOptions, t('preferences.densityAria'))}
          onSave={(density) => savePreference({ density })}
        />

        <PreferenceRow<UserPreferences['start_page']>
          value={preferences.start_page}
          label={t('preferences.startPageLabel')}
          display={<span className="truncate">{t(labelKeyFor(START_PAGE_KEYS, preferences.start_page))}</span>}
          renderEditor={choiceEditor(startPageOptions, t('preferences.startPageAria'))}
          onSave={(startPage) => savePreference({ start_page: startPage })}
        />
      </div>

      <LocalSettingsSection />
    </div>
  )
}
