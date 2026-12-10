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
 *  heading. The preference rows stay disabled until the preferences query
 *  lands (neutral placeholders before that); the browser-local rows never
 *  touch the server, so they render and work even while the query is
 *  loading or has failed. */
export default function PreferencesForm() {
  const { t } = useTranslation('settings')
  const { language, setLanguage } = useLanguage()
  const { preferences } = useUserPreferences()
  const queryClient = useQueryClient()

  // The PATCH response is written into the ['user-preferences'] cache before
  // the refetch is awaited, so every observer of that entry (this form,
  // ThemeContext, LanguageContext) serves the new value from the next render
  // on, without waiting for the network. The save promise settles only after
  // the refetch, so a row's Saved line never shows while the cache is still
  // settling.
  const savePreference = async (patch: PreferencesPatch) => {
    const updated = await authApi.updatePreferences(patch)
    queryClient.setQueryData(['user-preferences'], updated)
    await queryClient.invalidateQueries({ queryKey: ['user-preferences'] })
  }

  // Preference rows stay disabled until real data has arrived: before that
  // every row shows a neutral placeholder, and a save against it would look
  // like the app silently switched the user's setting. The placeholders
  // mirror UserPreferencesContext's own loading defaults.
  const loaded = preferences !== null

  // Registry-backed fields clamp stored codes that match no option (a stale
  // or empty code) to the registry default - Select renders a blank trigger
  // for a value that matches no option.
  const fontFamily = preferences && fontsRegistry.fonts.some((f) => f.code === preferences.font_family)
    ? preferences.font_family
    : fontsRegistry.defaultFont
  const numberFormat = preferences?.number_format || registry.defaultNumberFormat
  const theme = preferences?.theme ?? 'system'
  const calendarStartDay = preferences?.calendar_start_day ?? 7
  const density = preferences?.density ?? 'comfortable'
  const startPage = preferences?.start_page ?? 'home'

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
          disabled={!loaded}
        />

        {/* The theme row only saves the preference: ThemeContext watches the
            same ['user-preferences'] entry and applies the stored mode to the
            page each time it changes, so the page follows this row without
            local wiring. */}
        <PreferenceRow<UserPreferences['theme']>
          value={theme}
          label={t('preferences.themeLabel')}
          display={<span className="truncate">{t(labelKeyFor(THEME_KEYS, theme))}</span>}
          renderEditor={choiceEditor(themeOptions, t('preferences.themeAria'))}
          onSave={(nextTheme) => savePreference({ theme: nextTheme })}
          disabled={!loaded}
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
          disabled={!loaded}
        />

        <PreferenceRow<number>
          value={calendarStartDay}
          label={t('preferences.weekLabel')}
          display={
            <span className="truncate">
              {t(`weekdays.${WEEKDAY_NAMES[calendarStartDay - 1]}`)}
            </span>
          }
          renderEditor={choiceEditor(weekdayOptions, t('preferences.weekAria'))}
          onSave={(day) => savePreference({ calendar_start_day: day })}
          disabled={!loaded}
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
          disabled={!loaded}
        />

        <PreferenceRow<UserPreferences['density']>
          value={density}
          label={t('preferences.densityLabel')}
          display={<span className="truncate">{t(labelKeyFor(DENSITY_KEYS, density))}</span>}
          renderEditor={choiceEditor(densityOptions, t('preferences.densityAria'))}
          onSave={(nextDensity) => savePreference({ density: nextDensity })}
          disabled={!loaded}
        />

        <PreferenceRow<UserPreferences['start_page']>
          value={startPage}
          label={t('preferences.startPageLabel')}
          display={<span className="truncate">{t(labelKeyFor(START_PAGE_KEYS, startPage))}</span>}
          renderEditor={choiceEditor(startPageOptions, t('preferences.startPageAria'))}
          onSave={(nextStartPage) => savePreference({ start_page: nextStartPage })}
          disabled={!loaded}
        />
      </div>

      <LocalSettingsSection />
    </div>
  )
}
