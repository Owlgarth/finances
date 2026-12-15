import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AxiosError } from 'axios'
import { Check, Plus } from 'lucide-react'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import MainCurrencyField from '../currencies/MainCurrencyField'
import IconColorPicker from '../common/IconColorPicker'
import Modal from '../common/Modal'
import { currenciesApi } from '../../api/client'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useMainCurrency } from '../../hooks/useMainCurrency'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { useWorkspaceSwitch } from '../../hooks/useWorkspaceSwitch'
import { getApiErrorMessage } from '../../utils/errors'
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../common/formStyles'
import WorkspaceMark from '../workspace/WorkspaceMark'

interface CreateWorkspaceFormProps {
  onClose: () => void
}

/** How long the created notice holds its switch action (the switch notice's
 *  duration - both toasts offer one inline action button). */
const CREATED_NOTICE_MS = 6000

/** One created notice at a time: a second create replaces the previous
 *  notice instead of stacking. */
const CREATED_NOTICE_TOAST_ID = 'workspace-created'

// Starting-point choice rows (the language-picker row idiom): full-width
// selectable cards with a title and description line and a fixed-width
// check slot, press feedback, focus ring.
const choiceRowClass = (active: boolean) =>
  `w-full flex items-center gap-3 p-3 rounded-sm text-left transition-colors active:bg-surface-hover ` +
  `focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ` +
  (active ? 'border border-primary ring-1 ring-primary' : 'border border-border hover:bg-surface-hover')

/**
 * Create-workspace modal. Mount-per-use: the caller renders this component
 * ONLY while the flow is open - that conditional render is the open/close
 * mechanism, so the useState initializers re-run on every open and the
 * ['PLN'] preselection resets without a manual clear pass. All dismissals
 * (Close button, scrim, Escape) route through the Modal's overlay stack into
 * `onClose`. Creating never switches workspaces on its own: the created
 * notice carries a "switch to it now" action that moves the user through the
 * shared switch handler, so the switch's landing and switch-back notice
 * apply; until then the app stays exactly where it was.
 *
 * The starting point is a choice when the user already has a workspace:
 * empty books, or a copy of the current one (its currencies, active accounts
 * at zero balance, budgets with categories and planned amounts - the server
 * seeds them; the copied workspace's currency set wins over the picker
 * below, so the picker steps aside while copying). The first workspace keeps
 * the plain form.
 */
export default function CreateWorkspaceForm({ onClose }: CreateWorkspaceFormProps) {
  const { t } = useTranslation('settings')
  const { workspace, createWorkspace } = useWorkspace()
  const { switchTo } = useWorkspaceSwitch()
  // No autofocus on touch - don't yank the keyboard up over a fresh sheet.
  const isTouch = useIsTouch()
  const [name, setName] = useState('')
  // Starting point: empty books or a copy of the workspace the user is in
  // (the copy row only renders when a current workspace exists, so 'copy'
  // with workspace == null is unreachable).
  const [startFrom, setStartFrom] = useState<'empty' | 'copy'>('empty')
  // Workspace appearance keys; a null pair creates the workspace without one
  // (the update path has no clear-to-null either, so the picker never offers
  // an unset choice - picking a key is the only way a value appears).
  const [icon, setIcon] = useState<string | null>(null)
  const [color, setColor] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)

  // Options for a workspace that does not exist yet: the workspace-scoped
  // enabled-currencies hook reads the CURRENT workspace's set, which is wrong
  // here, so read the global catalog instead. The query key is shared with
  // the currencies settings section (coordinated name).
  const { data: catalog = [] } = useQuery({
    queryKey: ['currency-catalog'],
    queryFn: currenciesApi.catalog,
    // The endpoint requires an active current workspace: creating the
    // FIRST workspace legitimately gets a 400. Fail fast there instead of
    // retrying - the ['PLN'] preselection still submits and more currencies
    // can be enabled later in workspace settings.
    retry: (failureCount, error) => {
      const status = (error as AxiosError)?.response?.status
      if (status === 400 || status === 403) return false
      return failureCount < 1
    },
  })
  // The main currency plus the tapped extras; serialized [main, ...extras]
  // as currency_codes, index 0 = the main currency (shown first in every
  // list). Seeded with the standing default and upgraded to the likeliest
  // suggestion once the catalog above holds one - also the fallback shape
  // when this first-workspace query 400s and the catalog stays empty.
  // Custom rows ride in the list but cannot be picked: the field drops
  // them itself (a custom currency belongs to an existing workspace, and
  // a brand-new one cannot select it).
  const { value: currencyChoice, change: setCurrencyChoice } = useMainCurrency(catalog)

  const handleCreate = async () => {
    if (!name.trim()) return
    // Mirror of the name guard: Enter fires handleCreate even while the
    // submit button is disabled (see handleKeyDown). In empty-start mode
    // main is seeded at mount and every pick replaces it, so the guard is
    // structural; in copy mode no currency list is sent at all - the copied
    // workspace's set wins server-side.
    if (startFrom === 'empty' && !currencyChoice.main) return
    setIsSubmitting(true)
    try {
      // Creating stays in the current workspace; the notice below offers the
      // switch. The response is the workspace just created (id, name) - the
      // payload the switch action needs. Copy mode omits the currency list
      // (undefined, so the key leaves the wire) and names the copy source.
      const created = await createWorkspace(
        name.trim(),
        startFrom === 'copy' ? undefined : [currencyChoice.main, ...currencyChoice.extras],
        icon,
        color,
        false,
        startFrom === 'copy' && workspace ? workspace.id : undefined,
      )
      // The UndoToast idiom: the action button rides inside the message span
      // (the library has no action option), the caller keeps the id and
      // dismisses it when the action runs.
      toast(
        <span className="flex items-center">
          <span>{t('createWorkspace.created', { name: created.name })}</span>
          <button
            type="button"
            onClick={() => {
              toast.dismiss(CREATED_NOTICE_TOAST_ID)
              void switchTo(created)
            }}
            className="ml-3 shrink-0 rounded-sm text-[13px] font-semibold text-primary hover:text-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus touch-hit"
          >
            {t('createWorkspace.switchNow')}
          </button>
        </span>,
        { id: CREATED_NOTICE_TOAST_ID, duration: CREATED_NOTICE_MS },
      )
      onClose()
    } catch (error) {
      toast.error(getApiErrorMessage(error, t('createWorkspace.failed')))
    } finally {
      setIsSubmitting(false)
    }
  }

  // Enter submits from the name input. Escape is deliberately NOT handled
  // here: the surrounding Modal's overlay stack owns it, and a form-level
  // Escape branch would fight the stack's topmost-layer-only close.
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') handleCreate()
  }

  return (
    // `open` hardcoded: mount-per-use, the caller's render IS the open state
    // (see docblock). Default size 'md' - wide enough for the ordered
    // currency list; the panel's own cap keeps long catalogs scrollable.
    <Modal
      open
      onClose={onClose}
      title={t('createWorkspace.title')}
      className="p-6"
      footer={
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className={secondaryButtonClass}
          >
            {t('createWorkspace.cancel')}
          </button>
          <button
            type="button"
            onClick={handleCreate}
            disabled={isSubmitting || !name.trim() || (startFrom === 'empty' && !currencyChoice.main)}
            className={primaryButtonClass}
          >
            {isSubmitting ? t('createWorkspace.submitting') : t('createWorkspace.submit')}
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* What a workspace IS and when a budget is the right answer instead -
            said before the first field, so the decision to create at all is
            an informed one. */}
        <div className="space-y-2">
          <p className="text-sm text-text-muted">{t('createWorkspace.explanation')}</p>
          <p className="text-sm text-text-muted">{t('createWorkspace.whenBudget')}</p>
        </div>
        {workspace != null && (
          // Starting-point choice: offered whenever a current workspace
          // exists (the first-workspace form has nothing to copy). The
          // explanation states what a copy brings, so a near-empty current
          // workspace is not a trap choice.
          <div>
            <span id="create-workspace-start-label" className={labelClass}>
              {t('createWorkspace.startingPointLabel')}
            </span>
            <div role="group" aria-labelledby="create-workspace-start-label" className="space-y-2">
              <button
                type="button"
                onClick={() => setStartFrom('empty')}
                aria-pressed={startFrom === 'empty'}
                className={choiceRowClass(startFrom === 'empty')}
              >
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-medium text-text">{t('createWorkspace.startEmpty')}</span>
                  <span className="block text-xs text-text-muted">{t('createWorkspace.startEmptyHint')}</span>
                </span>
                <span className="w-4 shrink-0 flex items-center justify-center">
                  {startFrom === 'empty' && <Check size={16} className="text-primary" />}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setStartFrom('copy')}
                aria-pressed={startFrom === 'copy'}
                className={choiceRowClass(startFrom === 'copy')}
              >
                <WorkspaceMark workspace={workspace} />
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-medium text-text truncate">
                    {t('createWorkspace.copyCurrent', { name: workspace.name })}
                  </span>
                  <span className="block text-xs text-text-muted">{t('createWorkspace.copyHint')}</span>
                </span>
                <span className="w-4 shrink-0 flex items-center justify-center">
                  {startFrom === 'copy' && <Check size={16} className="text-primary" />}
                </span>
              </button>
            </div>
          </div>
        )}
        <div>
          <label htmlFor="create-workspace-name" className={labelClass}>{t('createWorkspace.nameLabel')}</label>
          <input
            id="create-workspace-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('createWorkspace.namePlaceholder')}
            maxLength={100}
            // Sans, not the shared mono register: a workspace name is prose,
            // not data. Page-local override - every other input keeps the
            // shared class unchanged (font-sans sorts after font-mono in the
            // compiled sheet, so the override wins at equal specificity).
            className={`${inputClass} font-sans`}
            autoFocus={!isTouch}
            onKeyDown={handleKeyDown}
          />
        </div>
        <IconColorPicker
          icon={icon}
          color={color}
          name={name}
          onChange={(next) => { setIcon(next.icon); setColor(next.color) }}
        />
        {workspace != null && startFrom === 'copy' ? (
          // The copied workspace's currency set wins, so the picker would
          // mislead - it says what to enable in an empty workspace.
          <p className="text-xs text-text-muted">
            {t('createWorkspace.copyCurrenciesNote', { name: workspace.name })}
          </p>
        ) : (
          <MainCurrencyField
            value={currencyChoice}
            onChange={setCurrencyChoice}
            currencies={catalog}
          />
        )}
      </div>
    </Modal>
  )
}

function CreateWorkspaceButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation('settings')
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-2 px-3 py-1.5 bg-primary text-white text-xs font-medium rounded-sm hover:bg-primary-hover transition-colors"
    >
      <Plus size={14} />
      {t('createWorkspace.createButton')}
    </button>
  )
}

export { CreateWorkspaceButton }
