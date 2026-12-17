import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import CurrencyPicker from './CurrencyPicker'
import CustomCurrencyForm from './CustomCurrencyForm'
import { currenciesApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useEnabledCurrencies } from '../../hooks/useDomain'
import { getApiErrorMessage } from '../../utils/errors'
import Modal from '../common/Modal'
import { primaryButtonClass } from '../common/formStyles'

interface AddCurrenciesSheetProps {
  /** 'multi' (default): the settings section's flow - pick several,
   *  confirm adds them all. 'single': the in-form add flow - a pick
   *  enables it, closes the sheet and hands the code to `onPicked`. */
  mode?: 'multi' | 'single'
  /** Single mode: called with the enabled code after a successful pick,
   *  right before the sheet closes - the enable has already run, so the
   *  opener only selects the currency. */
  onPicked?: (code: string) => void
  onClose: () => void
}

/**
 * The add-currencies sheet: the currency picker over the catalog rows that
 * are not enabled yet, and the custom-currency form's link at the bottom.
 * In the default multi mode the picker accumulates a selection behind a
 * confirm button whose label counts it. In single mode every pick is an
 * immediate action (the form add flow has nothing to confirm): the enable
 * runs, both cache keys invalidate, the code returns through `onPicked`
 * and the sheet closes. Mount-per-use modal shape: the caller's
 * conditional render IS the open/close mechanism, so the selection seeds
 * empty on every open.
 *
 * The multi-mode enables run as a client-side sequence over the existing
 * enable endpoint (no batch endpoint): saved codes leave the selection,
 * failed codes stay selected for a retry with their server message
 * toasted, and the enabled-catalog invalidation runs once after the loop
 * - a parallel Promise.all batch could not express partial failure. The
 * sheet closes only when every pick succeeded.
 */
export default function AddCurrenciesSheet({ mode = 'multi', onPicked, onClose }: AddCurrenciesSheetProps) {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('settings')
  const queryClient = useQueryClient()
  const { data: enabled = [] } = useEnabledCurrencies()
  // Same key the workspace-creation form uses - one shared cache entry for
  // the authenticated catalog across all consumers.
  const { data: catalog = [] } = useQuery({
    queryKey: ['currency-catalog'],
    queryFn: () => currenciesApi.catalog(),
  })

  const [values, setValues] = useState<string[]>([])
  const [customOpen, setCustomOpen] = useState(false)
  const single = mode === 'single'

  const enabledCodes = new Set(enabled.map((c) => c.code))
  // The sheet lists the catalog rows that are not enabled yet; the picker
  // names, groups (suggested first) and searches them itself.
  const addableCurrencies = catalog.filter((c) => !enabledCodes.has(c.code))

  const addMutation = useMutation({
    mutationFn: async (codes: string[]) => {
      const addableCodes = new Set(addableCurrencies.map((c) => c.code))
      const added: string[] = []
      const failed: Array<{ code: string; message: string }> = []
      for (const code of codes) {
        // Enabled meanwhile (e.g. just created as a custom currency):
        // re-sending it would fail, so the pick quietly drops out.
        if (!addableCodes.has(code)) continue
        try {
          await currenciesApi.enable(code)
          added.push(code)
        } catch (error) {
          failed.push({ code, message: getApiErrorMessage(error, t('currencies.enableFailed')) })
        }
      }
      return { added, failed }
    },
    onSuccess: ({ added, failed }) => {
      if (added.length > 0) {
        // One invalidation after the loop: the set-changing enables
        // refresh both the enabled set and the catalog view.
        queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['enabled-currencies']) })
        queryClient.invalidateQueries({ queryKey: ['currency-catalog'] })
        setValues((prev) => prev.filter((v) => !added.includes(v)))
      }
      failed.forEach((f) => toast.error(f.message))
      if (failed.length === 0 && added.length > 0) {
        toast.success(t('currencies.addedCount', { count: added.length }))
        onClose()
      }
    },
  })

  // Single mode's immediate action: enable the picked code, refresh both
  // keys, hand the code back and close. A failure toasts and keeps the
  // sheet open for a retry - the opener's currency field stays untouched.
  // No success toast: the opener selecting the returned code IS the
  // feedback, and the sheet's close confirms it.
  const pickMutation = useMutation({
    mutationFn: (code: string) => currenciesApi.enable(code),
    onSuccess: (_data, code) => {
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['enabled-currencies']) })
      queryClient.invalidateQueries({ queryKey: ['currency-catalog'] })
      onPicked?.(code)
      onClose()
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('currencies.enableFailed'))),
  })

  // A custom currency is enabled the moment it is created, so in single
  // mode a finished create IS a pick: the new code returns to the opener
  // like one (the create's own toast already fired).
  const handleSingleCreated = (code: string) => {
    onPicked?.(code)
    onClose()
  }

  return (
    <>
      <Modal open onClose={onClose} title={t('currencies.addCurrencies')} size="md" className="p-6">
        <div className="space-y-4">
          {/* Single mode: the immediate-action picker idiom - value pinned
              to null, no selection state, every pick fires its action
              (the refetch after the enable would shrink the derived list,
              but the sheet closes first anyway). No visible label - the
              sheet title names the surface, and the picker's aria-label
              carries the accessible name. */}
          {single ? (
            <CurrencyPicker
              mode="single"
              value={null}
              onChange={(code) => pickMutation.mutate(code)}
              currencies={addableCurrencies}
              primaryCode={enabled[0]?.code}
              placeholder={t('currencies.selectPlaceholder')}
              aria-label={t('currencies.addPickerAria')}
              disabled={pickMutation.isPending}
              anchored
              className="w-full"
            />
          ) : (
            <>
              {/* Immediate-action list, multi flavor: picks accumulate in the
                  selection until Add fires; the refetch after the batch removes
                  the enabled rows from the derived option list. */}
              <CurrencyPicker
                mode="multi"
                values={values}
                onChange={setValues}
                currencies={addableCurrencies}
                primaryCode={enabled[0]?.code}
                placeholder={t('currencies.selectPlaceholder')}
                aria-label={t('currencies.addPickerAria')}
                disabled={addMutation.isPending}
                anchored
                className="w-full"
              />
              <button
                type="button"
                onClick={() => addMutation.mutate(values)}
                disabled={values.length === 0 || addMutation.isPending}
                className={`${primaryButtonClass} w-full`}
              >
                {addMutation.isPending
                  ? t('currencies.adding')
                  : t('currencies.addSheetConfirm', { count: values.length })}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setCustomOpen(true)}
            className="text-xs text-text-muted hover:text-text transition-colors"
          >
            {t('currencies.customLink')}
          </button>
        </div>
      </Modal>
      {/* Rendered after the sheet's Modal: both overlays sit at the shared
          z-modal level, so DOM order stacks the form on top and the
          mount-order Escape stack closes the form first. The sheet stays
          mounted underneath - chain-closing it would destroy the typed
          selection. */}
      {customOpen && (
        <CustomCurrencyForm
          onClose={() => setCustomOpen(false)}
          onCreated={single ? handleSingleCreated : (code) => setValues((prev) => prev.filter((v) => v !== code))}
        />
      )}
    </>
  )
}
