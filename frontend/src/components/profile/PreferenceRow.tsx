import { useState } from 'react'
import type { ReactNode } from 'react'
import { Check } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { SelectOption } from '../common/Select'
import Select from '../common/Select'
import { FieldEditorShell } from '../transactions/recordParts'
import EditableField from '../common/EditableField'
import type { EditorBag } from '../common/EditableField'

interface PreferenceRowProps<T> {
  /** Committed value (passed through to EditableField). */
  value: T
  /** Row label, already translated by the caller. */
  label: string
  /** Read-only rendering of the committed value. */
  display: ReactNode
  /** Renders the editing UI for this one field (see EditableField). */
  renderEditor: (bag: EditorBag<T>) => ReactNode
  /** Persists the value. Resolving shows the row's Saved line; rejecting
   *  shows the server message under the row instead. */
  onSave: (value: T) => Promise<unknown>
  /** Read-only row: the display renders but cannot be edited. */
  disabled?: boolean
}

/** One autosaving settings row: an EditableField plus a muted "Saved" line
 *  under it. The line appears when a save resolves and clears the moment the
 *  next save starts, so a row never claims a stale save. */
export default function PreferenceRow<T>({
  value,
  label,
  display,
  renderEditor,
  onSave,
  disabled = false,
}: PreferenceRowProps<T>) {
  const { t } = useTranslation('settings')
  const [saved, setSaved] = useState(false)

  const wrappedSave = async (next: T) => {
    setSaved(false)
    // Dismissed without a change: no write, no Saved line. A choice editor's
    // outside-click blur and a text editor's blur both commit, including the
    // no-change case - an unchanged value must not PATCH the server.
    if (next === value) return
    await onSave(next)
    setSaved(true)
  }

  return (
    <div>
      <EditableField
        value={value}
        label={label}
        display={display}
        renderEditor={renderEditor}
        onSave={wrappedSave}
        disabled={disabled}
      />
      {saved && (
        <div role="status" className="mt-1 flex items-center gap-1 text-[11px] text-text-muted">
          <Check size={12} className="shrink-0" aria-hidden="true" />
          <span>{t('preferences.saved')}</span>
        </div>
      )}
    </div>
  )
}

/** Editor factory for a save-on-pick choice row: a Select in the shared
 *  blur/keyboard shell (Escape-only keys - Enter belongs to the control).
 *  Picking commits in the same handler via commitWith, because commit()
 *  would read the not-yet-updated draft. On phones the Select's own panel
 *  stacks over the row's sheet and closes before onChange fires. */
export function choiceEditor<T extends string | number>(
  options: SelectOption<T>[],
  ariaLabel?: string,
) {
  return (bag: EditorBag<T>) => (
    <FieldEditorShell bag={bag} escapeOnly>
      <Select<T>
        value={bag.value}
        onChange={(v) => {
          bag.onChange(v)
          bag.commitWith(v)
        }}
        options={options}
        aria-label={ariaLabel}
        className="w-full"
      />
    </FieldEditorShell>
  )
}
