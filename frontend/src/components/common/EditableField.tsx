import { useEffect, useRef, useState } from 'react'
import type { FocusEvent, KeyboardEvent, ReactNode } from 'react'
import axios from 'axios'
import { AlertCircle, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useBreakpoint } from '../../hooks/useBreakpoint'
import { getApiErrorMessage } from '../../utils/errors'
import BottomSheet from './BottomSheet'
import { controlHeightClass, labelClass, primaryButtonClass, secondaryButtonClass } from './formStyles'

/** Where an editor session's caret belongs: a text-like control (an input
 *  or textarea) first, so editors whose removable controls sit before the
 *  input in DOM order (TagInput's chips) still open on the input rather
 *  than on a chip's remove button. Editors without a text-like control
 *  (Select, DateQuickPick, SegmentedControl) fall back to the first
 *  tabbable control in DOM order. Hidden inputs are excluded so a
 *  display:none anchor input can never win. */
const TEXT_LIKE_SELECTOR = 'input:not([type="hidden"]), textarea'
const FOCUSABLE_SELECTOR =
  'input:not([type="hidden"]), textarea, select, button, [tabindex]:not([tabindex="-1"])'

/** Everything a field editor needs. `inputProps` is spread on the INDIVIDUAL
 * text-like input (input/textarea), never on a wrapper element - a wrapper
 * onKeyDown would hijack Enter from focused buttons inside it. Single-line
 * editors get Enter=commit, Escape=cancel, blur=commit. Multiline editors
 * override onKeyDown to keep Escape-cancel only: Enter must insert a newline,
 * and commit happens on blur or the sheet's Save button. Every handled
 * Escape is preventDefaulted (also in overrides): an enclosing host's
 * document-level Escape listener reads defaultPrevented and must not also
 * close the panel around the just-cancelled editor. */
export interface EditorBag<T> {
  value: T
  onChange: (next: T) => void
  commit: () => void
  /** Commits an explicit value in the same handler that picked it. A choice
   *  editor (Select, MultiSelect pick) calls onChange then wants the save to
   *  fire immediately: commit() cannot do that there, because it reads the
   *  draft state, which has not updated yet in the same handler. */
  commitWith: (next: T) => void
  cancel: () => void
  inputProps: {
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => void
    onBlur: (e: FocusEvent<HTMLElement>) => void
  }
}

export interface EditableFieldProps<T> {
  /** Committed value. Seeds the draft every time editing starts. */
  value: T
  /** Row label, already translated by the caller. */
  label: string
  /** Read-only rendering of the committed value (what the row shows when idle). */
  display: ReactNode
  /** Renders the editing UI for this one field. */
  renderEditor: (bag: EditorBag<T>) => ReactNode
  /** Persists the draft. The row stays in its saving state until this resolves;
   *  whether that includes the refetch is the caller's choice. Rejecting shows
   *  the rejection's message under the row and restores the previous value:
   *  an API failure shows the server's detail, a plain thrown Error shows its
   *  own already-translated text. */
  onSave: (value: T) => Promise<unknown>
  /** Read-only row: the display renders but cannot be edited. */
  disabled?: boolean
}

export default function EditableField<T>({
  value,
  label,
  display,
  renderEditor,
  onSave,
  disabled = false,
}: EditableFieldProps<T>) {
  const { isMobile } = useBreakpoint()
  const { t } = useTranslation('common')

  // All editing state sits above the mobile/fine-pointer variant branches:
  // a resize across the 640px boundary mid-edit swaps presentation and the
  // typed draft must survive it.
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState<T>(value)

  // Focus contract: opening a session puts the caret in the editor's
  // text-like control, else its first focusable one (text inputs also get
  // their content selected), and closing one returns focus to the idle
  // display button - unless the user already moved focus themselves (a
  // blur-commit click on another control must not be stolen back). The
  // editor mounts in exactly one slot per viewport - inline on fine
  // pointers, the one-field sheet on phones - so both arms probe whichever
  // slot is in the document. The sheet's slot is still mounted through its
  // 80ms exit animation, which is exactly when its focused input is about
  // to be detached and needs the hand-back.
  const displayButtonRef = useRef<HTMLButtonElement | null>(null)
  const inlineSlotRef = useRef<HTMLDivElement | null>(null)
  const sheetSlotRef = useRef<HTMLDivElement | null>(null)
  const wasEditingRef = useRef(false)

  useEffect(() => {
    // Transition gate only: every field mounts idle, so without the latch the
    // close arm would yank focus to this row's button on mount.
    if (editing === wasEditingRef.current) return
    wasEditingRef.current = editing
    if (editing) {
      const slot = inlineSlotRef.current ?? sheetSlotRef.current
      const textLike = slot?.querySelector<HTMLElement>(TEXT_LIKE_SELECTOR) ?? null
      const first =
        textLike ?? slot?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? null
      if (!first) return
      first.focus()
      if (first instanceof HTMLInputElement && first.type === 'text') first.select()
      return
    }
    // Close arm: take the return when focus fell to <body> (Escape, Enter
    // commit, a save settling) or is still sitting inside a slot that is
    // about to unmount (the sheet's exit window). Skip when it landed on a
    // live control outside the editor - the user owns it.
    const active = document.activeElement
    if (active !== document.body) {
      const stillInsideEditor =
        (inlineSlotRef.current?.contains(active) ?? false) ||
        (sheetSlotRef.current?.contains(active) ?? false)
      if (!stillInsideEditor) return
    }
    displayButtonRef.current?.focus()
  }, [editing])

  function startEdit() {
    setError(null)
    setDraft(value)
    setEditing(true)
  }

  function cancel() {
    if (saving) return // a save in flight must settle; the row/sheet shows it
    setEditing(false)
  }

  async function commitValue(next: T) {
    if (!editing || saving) return
    setSaving(true)
    try {
      await onSave(next)
      setError(null)
      setEditing(false)
    } catch (err) {
      // Failed save: the editor unmounts (the display renders the caller's
      // committed data again, which restores the previous value) and the
      // message shows under the row. Records throw plain, already-translated
      // Errors for local validation (an invalid amount), so prefer a plain
      // Error's own text; everything else - axios failures even without a
      // detail body, non-Error throwables, an empty message - keeps the
      // curated getApiErrorMessage path.
      setError(
        err instanceof Error && !axios.isAxiosError(err) && err.message !== ''
          ? err.message
          : getApiErrorMessage(err, t('editableField.updateFailed')),
      )
      setEditing(false)
    } finally {
      setSaving(false)
    }
  }

  function commit() {
    void commitValue(draft)
  }

  const editor = renderEditor({
    value: draft,
    onChange: setDraft,
    commit,
    commitWith: (next) => {
      setDraft(next)
      void commitValue(next)
    },
    cancel,
    inputProps: {
      onKeyDown: (e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        } else if (e.key === 'Escape') {
          // Mark the keypress consumed on the native event: this Escape
          // ends the editor, and a document-level Escape listener in an
          // enclosing host (DetailPanel's close) reads defaultPrevented
          // so the panel around the editor stays open.
          e.preventDefault()
          cancel()
        }
      },
      onBlur: (e) => {
        // Inside the sheet, commit is the Save button's job: moving focus
        // between the field and the sheet's buttons must not fire a save.
        if (isMobile) return
        // A blur fired while the editor is being detached from the document
        // (a cancel or a settled save just unmounted it) ends the session -
        // it must not re-commit. A real blur on a live editor commits.
        if (!e.currentTarget.isConnected) return
        commit()
      },
    },
  })

  const savingLabel = (
    <span className="flex items-center gap-1.5 text-xs text-text-muted">
      <Loader2 size={13} className="animate-spin" aria-hidden="true" />
      {t('editableField.saving')}
    </span>
  )

  return (
    <div>
      <div className={`flex items-center justify-between gap-3 py-1.5 ${controlHeightClass}`}>
        <span className="shrink-0 text-[11px] font-medium uppercase tracking-wider text-text-muted">
          {label}
        </span>
        {editing ? (
          // Phone presentation is the sheet below: the inline slot renders
          // nothing while mobile, so no dimmed duplicate editor sits under
          // the sheet. The draft survives either way - editing state sits
          // above the variants, so a width crossing mid-edit only swaps
          // which slot mounts the editor.
          !isMobile && (
            <div ref={inlineSlotRef} className="flex min-w-0 flex-1 justify-end">
              {saving ? savingLabel : editor}
            </div>
          )
        ) : (
          // The idle button IS the row's tap target: on a coarse pointer it
          // carries the 44px floor itself and negates the row's vertical
          // padding to cover the row's full height without growing the row
          // (button content centers vertically, so the value text stays put).
          <button
            ref={displayButtonRef}
            type="button"
            onClick={startEdit}
            disabled={disabled}
            className="min-w-0 flex-1 truncate text-right text-[13px] pointer-coarse:min-h-[44px] pointer-coarse:-my-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus disabled:cursor-default"
          >
            {display}
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="mt-1 flex items-center gap-1 text-[11px] text-negative font-medium">
          <AlertCircle size={12} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Phone panel: one-field sheet. Rendered whenever mobile (not gated on
          `editing`) so BottomSheet can play its exit animation after a save or
          cancel - same contract as Select's mobile panel. */}
      {isMobile && (
        <BottomSheet open={editing} onClose={cancel} aria-label={label}>
          <div ref={sheetSlotRef} className="px-4 pb-4">
            <label className={labelClass}>{label}</label>
            {saving ? savingLabel : editor}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={cancel}
                disabled={saving}
                className={secondaryButtonClass}
              >
                {t('editableField.cancel')}
              </button>
              <button
                type="button"
                onClick={commit}
                disabled={saving}
                className={`flex items-center gap-1.5 ${primaryButtonClass}`}
              >
                {saving && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
                {saving ? t('editableField.saving') : t('editableField.save')}
              </button>
            </div>
          </div>
        </BottomSheet>
      )}
    </div>
  )
}
