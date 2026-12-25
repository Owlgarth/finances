// The eight settings sections, in display order. `key` is the URL `section`
// param value (/settings?section=...); the label/summary members are catalog
// keys resolved by the page's own translator - module scope holds keys, never
// translated text. profile and lists carry no static summary: their phone-list
// line is user data (the signed-in user's name and email, the workspace name).
export const SETTINGS_SECTIONS = [
  { key: 'profile', labelKey: 'sections.profile', summaryKey: null },
  { key: 'security', labelKey: 'sections.security', summaryKey: 'summaries.security' },
  { key: 'preferences', labelKey: 'sections.preferences', summaryKey: 'summaries.preferences' },
  { key: 'notifications', labelKey: 'sections.notifications', summaryKey: 'summaries.notifications' },
  { key: 'lists', labelKey: 'sections.lists', summaryKey: null },
  { key: 'favorites', labelKey: 'sections.favorites', summaryKey: 'summaries.favorites' },
  { key: 'data', labelKey: 'sections.data', summaryKey: 'summaries.data' },
  { key: 'danger', labelKey: 'sections.danger', summaryKey: 'summaries.danger' },
] as const

export type SettingsSectionKey = (typeof SETTINGS_SECTIONS)[number]['key']

export function isSettingsSectionKey(value: string | null): value is SettingsSectionKey {
  return SETTINGS_SECTIONS.some((section) => section.key === value)
}
