import { useId, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { X, AlertCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useCreateTag, useTags } from '../../hooks/useTags'
import { usePermissions } from '../../hooks/usePermissions'
import { getApiErrorMessage } from '../../utils/errors'
import { controlHeightClass, inputClass } from './formStyles'
import { listboxPanelClass } from './listboxParts'

export interface TagInputProps {
  /** The selected tag ids (controlled, insertion-ordered). */
  value: number[]
  /** Called with the full new id list after every pick or chip removal. */
  onChange: (ids: number[]) => void
  'aria-label': string
  disabled?: boolean
}

/**
 * Type-to-find tag picker: a text input whose options are the workspace's
 * shared tags. Typing filters by name; a pick (click, or Enter on a
 * highlighted row) adds the id; Enter on text that names an existing tag
 * adds that tag; Enter on any other text CREATES the tag and adds it -
 * creation is writer-only (a viewer's input offers picks only). Selected
 * tags render as removable chips before the input.
 *
 * An input-anchored combobox, deliberately a sibling of useListboxPanel
 * (that hook's contract is a trigger button + panel pair): the panel opens
 * on focus, blur closes it after a short delay so a click on a row that
 * blurs first still lands, Enter is bounds-checked (a refetch can shrink
 * the list under a highlight), typing resets the highlight, Escape is
 * consumed so a surrounding Modal does not also close, and the plain input
 * carries conditional aria-controls/aria-activedescendant.
 *
 * The component never submits a surrounding form: Enter is always
 * preventDefaulted. Internal interactions (rows, chip X) prevent the
 * mousedown default so focus stays on the input - no internal blur can
 * commit a wrapping blur-save editor (the record's EditableField) or close
 * the panel before the action lands. A failed create closes the panel,
 * shows the server's message under the input, and keeps the typed text.
 */
export default function TagInput({ value, onChange, 'aria-label': ariaLabel, disabled = false }: TagInputProps) {
  const { t } = useTranslation('transactions')
  const { canWrite } = usePermissions()
  const { data: tags = [] } = useTags()
  const createTag = useCreateTag()
  const listId = useId()
  const blurTimer = useRef<number | null>(null)

  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(-1)
  const [createError, setCreateError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const selected = new Set(value)
  const tagById = new Map(tags.map((tag) => [tag.id, tag]))
  const needle = text.trim().toLowerCase()
  // Already-picked tags drop out of the options: picking twice must not
  // re-add a duplicate id.
  const filtered = tags
    .filter((tag) => !selected.has(tag.id))
    .filter((tag) => (needle ? tag.name.toLowerCase().includes(needle) : true))
  // Enter creates only when the text names no existing tag (the exact match
  // wins) and the user may write.
  const exactMatch = needle ? tags.some((tag) => tag.name.toLowerCase() === needle) : false
  const canCreate = canWrite && needle !== '' && !exactMatch

  const addTag = (id: number) => {
    if (!selected.has(id)) onChange([...value, id])
    setText('')
    setHighlight(-1)
    setCreateError(null)
  }

  const removeTag = (id: number) => {
    const next = value.filter((v) => v !== id)
    onChange(next)
    // Removing the LAST chip unmounts its X button with the focus on it
    // (a keyboard removal; a pointer one never left the input), dropping
    // focus to <body> - the wrapping blur-save editor then never sees a
    // blur and stays open with nothing focused. Hand the caret back to the
    // input; with chips remaining it keeps its own focus.
    if (next.length === 0) inputRef.current?.focus()
  }

  // Keep focus on the input: preventing the mousedown default suppresses the
  // focus change, so the button's click fires without a blur in between.
  const keepFocus = (e: MouseEvent) => {
    e.preventDefault()
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      if (open) {
        // Consume the key: a surrounding Modal's document-level Escape
        // listener reads defaultPrevented and must not also close the dialog.
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        setHighlight(-1)
      }
      return
    }
    // Never submit the surrounding form.
    if (e.key === 'Enter') {
      e.preventDefault()
      if (highlight >= 0 && highlight < filtered.length) {
        addTag(filtered[highlight].id)
      } else if (exactMatch) {
        const tag = tags.find((tag) => tag.name.toLowerCase() === needle)
        if (tag) addTag(tag.id)
      } else if (canCreate && !createTag.isPending) {
        setCreateError(null)
        createTag.mutateAsync({ name: text.trim() }).then(
          (tag) => addTag(tag.id),
          (err) => {
            setCreateError(getApiErrorMessage(err, t('tags.createFailed')))
            // Close the panel so the message under the input is visible;
            // clearing the highlight also stops a second Enter from picking
            // a row the closed panel no longer shows.
            setOpen(false)
            setHighlight(-1)
          },
        )
      }
      return
    }
    if (!open) return
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        setHighlight((prev) => (filtered.length === 0 ? -1 : prev < 0 ? 0 : (prev + 1) % filtered.length))
        break
      case 'ArrowUp':
        e.preventDefault()
        setHighlight((prev) => (filtered.length === 0 ? -1 : prev <= 0 ? filtered.length - 1 : prev - 1))
        break
      case 'Home':
        e.preventDefault()
        setHighlight(filtered.length === 0 ? -1 : 0)
        break
      case 'End':
        e.preventDefault()
        setHighlight(filtered.length === 0 ? -1 : filtered.length - 1)
        break
      default:
        break
    }
  }

  // Selected chips first, then the input. The chips sit inside the combobox
  // wrapper so a click on one never leaves the editor.
  const chips: ReactNode =
    value.length > 0 ? (
      <div className="flex flex-wrap gap-1.5">
        {value.map((id) => {
          const tag = tagById.get(id)
          if (!tag) return null
          return (
            <span
              key={id}
              className="flex items-center gap-1 rounded-sm border border-border bg-surface pl-2 pr-1 text-xs text-text"
            >
              {tag.name}
              {!disabled && (
                <button
                  type="button"
                  onMouseDown={keepFocus}
                  onClick={() => removeTag(id)}
                  aria-label={t('tags.removeAria', { name: tag.name })}
                  className="flex items-center justify-center p-1 text-text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                >
                  <X size={12} className="shrink-0" aria-hidden="true" />
                </button>
              )}
            </span>
          )
        })}
      </div>
    ) : null

  return (
    <div>
      <div className="relative">
        <div className="flex flex-col gap-2">
          {chips}
          <input
            ref={inputRef}
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              // Re-filtering moves the rows; a stale highlight could point
              // past the end of the shrunken list.
              setHighlight(-1)
              setCreateError(null)
            }}
            onFocus={() => {
              if (blurTimer.current !== null) {
                window.clearTimeout(blurTimer.current)
                blurTimer.current = null
              }
              setOpen(true)
            }}
            onBlur={() => {
              // Delayed close: clicking a row that blurs the input first
              // (the panel's non-button areas) must still land. Rows and
              // chips keep focus themselves; this only guards the rest.
              blurTimer.current = window.setTimeout(() => setOpen(false), 150)
            }}
            onKeyDown={handleKeyDown}
            disabled={disabled}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-label={ariaLabel}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={open && highlight >= 0 ? `${listId}-opt-${highlight}` : undefined}
            className={inputClass + ' disabled:cursor-not-allowed'}
          />
        </div>
        {open && (
          <div id={listId} role="listbox" aria-label={ariaLabel} className={listboxPanelClass + ' max-w-full'}>
            {filtered.map((tag, i) => (
              <button
                key={tag.id}
                id={`${listId}-opt-${i}`}
                type="button"
                role="option"
                aria-selected={i === highlight}
                tabIndex={-1}
                onMouseDown={keepFocus}
                onClick={() => addTag(tag.id)}
                className={
                  'w-full flex items-center gap-2 px-2 text-left text-xs text-text transition-colors ' +
                  `${controlHeightClass} ` +
                  (i === highlight ? 'bg-surface-hover ' : 'hover:bg-surface-hover ')
                }
              >
                {/* Wraps instead of truncating: a tag option label clipped
                    mid-name is unreadable, and the row floor holds. */}
                <span className="min-w-0 break-words">{tag.name}</span>
              </button>
            ))}
            {tags.length === 0 && <div className="px-2 py-1.5 text-xs text-text-muted">{t('tags.empty')}</div>}
            {canCreate && (
              <div className="px-2 py-1.5 text-xs text-text-muted border-t border-border">
                {t('tags.createHint', { name: text.trim() })}
              </div>
            )}
          </div>
        )}
      </div>
      {createError && (
        <div role="alert" className="mt-1 flex items-center gap-1 text-[11px] text-negative font-medium">
          <AlertCircle size={12} className="shrink-0" />
          <span>{createError}</span>
        </div>
      )}
    </div>
  )
}
