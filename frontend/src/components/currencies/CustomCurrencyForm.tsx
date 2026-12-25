import { useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { currenciesApi } from '../../api/client'
import { wsKey } from '../../api/queryKeys'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { getApiErrorMessage } from '../../utils/errors'
import Modal from '../common/Modal'
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../common/formStyles'

// Mirrors the backend enable-schema's code pattern.
const CUSTOM_CODE_PATTERN = /^[A-Z]{3,8}$/

interface CustomCurrencyFormProps {
  onClose: () => void
  /** Runs after a successful create, beside the caller's own refetch: the
      add sheet drops the new code from its selection, since the currency
      is now enabled and re-enabling it would fail. */
  onCreated?: (code: string) => void
}

/**
 * The custom-currency form, opened from the add-currencies sheet's link at
 * the bottom. Mount-per-use modal shape: the caller's conditional render IS
 * the open/close mechanism, so every open seeds empty fields and the state
 * resets by unmount - the field clears live in the unmount, not onSuccess.
 * When the caller keeps its sheet mounted underneath (the add sheet does),
 * this modal renders AFTER it: both overlays sit at the shared z-modal
 * level, so DOM order stacks this on top and the mount-order Escape stack
 * closes this form first.
 */
export default function CustomCurrencyForm({ onClose, onCreated }: CustomCurrencyFormProps) {
  const { workspace } = useWorkspace()
  const { t } = useTranslation('settings')
  const queryClient = useQueryClient()
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [symbol, setSymbol] = useState('')
  // The form's id: the pinned footer's submit button associates with the form
  // through it, because the footer slot renders outside the form element that
  // wraps the fields. Enter in any field still submits.
  const formId = useId()

  // The code-exists validation reads the same catalog cache entry every
  // other consumer shares - never a second fetch path.
  const { data: catalog = [] } = useQuery({
    queryKey: ['currency-catalog'],
    queryFn: () => currenciesApi.catalog(),
  })

  const createMutation = useMutation({
    // No decimals field - storage and display are 2dp everywhere.
    mutationFn: () =>
      currenciesApi.createCustom({
        code: code.trim(),
        name: name.trim(),
        symbol: symbol.trim(),
      }),
    onSuccess: () => {
      // The set-changing mutations (enable / disable / custom) change both
      // the enabled set and the catalog view (workspace customs
      // appear/disappear), so they invalidate both keys.
      queryClient.invalidateQueries({ queryKey: wsKey(workspace?.id, ['enabled-currencies']) })
      queryClient.invalidateQueries({ queryKey: ['currency-catalog'] })
      toast.success(t('currencies.addedToast', { code: code.trim() }))
      onCreated?.(code.trim())
      onClose()
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('currencies.customFailed'))),
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!CUSTOM_CODE_PATTERN.test(code.trim())) return toast.error(t('currencies.codeInvalid'))
    if (catalog.some((c) => c.code === code.trim())) return toast.error(t('currencies.codeExists'))
    if (!name.trim()) return toast.error(t('currencies.nameRequired'))
    if (!symbol.trim()) return toast.error(t('currencies.symbolRequired'))
    createMutation.mutate()
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('currencies.addCustom')}
      size="md"
      className="p-6"
      footer={
        <div className="flex items-center gap-2">
          <button type="submit" form={formId} disabled={createMutation.isPending} className={primaryButtonClass}>
            {createMutation.isPending ? t('currencies.adding') : t('currencies.add')}
          </button>
          <button type="button" onClick={onClose} className={secondaryButtonClass}>
            {t('currencies.cancel')}
          </button>
        </div>
      }
    >
      <form id={formId} role="form" aria-label={t('currencies.addCustomAria')} onSubmit={handleSubmit} className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="custom-currency-code" className={labelClass}>{t('currencies.codeLabel')}</label>
            <input
              id="custom-currency-code"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              className={inputClass}
              placeholder={t('currencies.codePlaceholder')}
              maxLength={8}
            />
          </div>
          <div>
            <label htmlFor="custom-currency-name" className={labelClass}>{t('currencies.nameLabel')}</label>
            <input
              id="custom-currency-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={inputClass}
              placeholder={t('currencies.namePlaceholder')}
              maxLength={64}
            />
          </div>
          <div>
            <label htmlFor="custom-currency-symbol" className={labelClass}>{t('currencies.symbolLabel')}</label>
            <input
              id="custom-currency-symbol"
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              className={inputClass}
              placeholder={t('currencies.symbolPlaceholder')}
              maxLength={8}
            />
          </div>
          {/* No decimals input - the invariant helper states why. */}
          <p className="self-end text-[11px] text-text-muted sm:col-span-2">
            {t('currencies.decimalsNote')}
          </p>
        </div>
      </form>
    </Modal>
  )
}
