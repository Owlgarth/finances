// The workspace page's sections, in display order. `key` is the URL `section`
// param value (/workspace?section=...); the label/summary members are catalog
// keys resolved by the page's own translator - module scope holds keys, never
// translated text.
// The currencies section is permission-gated at render time (managing them
// needs an admin role), so it has no is-permitted member here - the page
// filters the list. The invitations section is gated the same way (only
// owners and admins can send or list invites).
export const WORKSPACE_SECTIONS = [
  { key: 'general', labelKey: 'workspacePage.sections.general', summaryKey: 'workspacePage.summaries.general' },
  { key: 'currencies', labelKey: 'workspacePage.sections.currencies', summaryKey: 'workspacePage.summaries.currencies' },
  { key: 'tags', labelKey: 'workspacePage.sections.tags', summaryKey: 'workspacePage.summaries.tags' },
  { key: 'members', labelKey: 'workspacePage.sections.members', summaryKey: 'workspacePage.summaries.members' },
  { key: 'invitations', labelKey: 'workspacePage.sections.invitations', summaryKey: 'workspacePage.summaries.invitations' },
  { key: 'danger', labelKey: 'workspacePage.sections.danger', summaryKey: 'workspacePage.summaries.danger' },
] as const

export type WorkspaceSectionKey = (typeof WORKSPACE_SECTIONS)[number]['key']

export function isWorkspaceSectionKey(value: string | null): value is WorkspaceSectionKey {
  return WORKSPACE_SECTIONS.some((section) => section.key === value)
}
