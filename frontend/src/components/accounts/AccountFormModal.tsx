import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import Modal from '../common/Modal'
import Switch from '../common/Switch'
import IconColorPicker from '../common/IconColorPicker'
import InfoHint from '../common/InfoHint'
import CurrencyPicker from '../currencies/CurrencyPicker'
import AddCurrenciesSheet from '../currencies/AddCurrenciesSheet'
import { accountsApi } from '../../api/client'
import type { Account, AccountType } from '../../types'
import { useAccounts, useEnabledCurrencies } from '../../hooks/useDomain'
import { usePermissions } from '../../hooks/usePermissions'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { getApiErrorMessage } from '../../utils/errors'
import { normalizeAmountInput } from '../../utils/amountInput'
import { ACCOUNT_KIND_LIST } from './accountKinds'
import { controlHeightClass, inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../common/formStyles'

interface Props {
  open: boolean
  onClose: () => void
  account?: Account | null
}

export default function AccountFormModal({ open, onClose, account }: Props) {
  const { t } = useTranslation('accounts')
  const { t: tCommon } = useTranslation('common')
  const isEdit = !!account
  const queryClient = useQueryClient()
  // No autofocus on touch - don't yank the keyboard up over a fresh modal.
  const isTouch = useIsTouch()
  const { canManageCurrencies } = usePermissions()
  const { data: currencies = [] } = useEnabledCurrencies()
  // Active accounts only: the backend counts a currency's first account
  // among active rows when it hands out the automatic default, so the
  // form's own "will be the default" claim reads the same list.
  const { data: accounts = [] } = useAccounts()

  const [name, setName] = useState(account?.name ?? '')
  const [type, setType] = useState<AccountType>(account?.type ?? 'bank')
  const [currencyCode, setCurrencyCode] = useState<string | null>(account?.currency_code ?? null)
  const [openingBalance, setOpeningBalance] = useState(account?.opening_balance ?? '0')
  const [isDefault, setIsDefault] = useState(account?.is_default_for_currency ?? false)
  const [showOpeningBalance, setShowOpeningBalance] = useState(false)
  const [icon, setIcon] = useState<string | null>(account?.icon ?? null)
  const [color, setColor] = useState<string | null>(account?.color ?? null)
  const [note, setNote] = useState(account?.note ?? '')
  const [excludeFromTotals, setExcludeFromTotals] = useState(account?.exclude_from_totals ?? false)
  // The in-form add-currency flow: the picker's action row opens the
  // single-mode sheet; the pick lands back in the currency field.
  const [addCurrencyOpen, setAddCurrencyOpen] = useState(false)
  const kindRefs = useRef<(HTMLButtonElement | null)[]>([])
  // The form's id: the pinned footer's submit button associates with the form
  // through it, because the footer slot renders outside the form element that
  // wraps the fields. Enter in any field still submits.
  const formId = useId()

  // Session tracker for the render-adjust below: the open flip, or a
  // mid-open account swap, starts a new seeding session. The sentinel
  // initializer (closed, no source) can never match a real session, so the
  // first open always seeds. Needed because this modal is permanently
  // mounted (AccountsPage renders it unconditionally, no key): the useState
  // initializers above ran once at page load - with account undefined - so
  // without a re-seed on every open, Edit opens a blank form that saves
  // opening_balance: '0'.
  const [session, setSession] = useState<{
    open: boolean
    mode: 'edit' | 'create' | 'none'
    source: Account | null
  }>({ open: false, mode: 'none', source: null })

  // Re-seed every field from the prop at each session boundary. React
  // discards this render pass and re-runs the component with the seeded
  // state before anything commits.
  const mode = account ? 'edit' : 'create'
  const source = account ?? null
  const seeding = open !== session.open || session.mode !== mode || session.source !== source
  if (seeding) setSession({ open, mode, source })
  if (seeding && open) {
    setName(account?.name ?? '')
    setType(account?.type ?? 'bank')
    setCurrencyCode(account?.currency_code ?? null)
    setOpeningBalance(account?.opening_balance ?? '0')
    setIsDefault(account?.is_default_for_currency ?? false)
    setIcon(account?.icon ?? null)
    setColor(account?.color ?? null)
    setNote(account?.note ?? '')
    setExcludeFromTotals(account?.exclude_from_totals ?? false)
    // The starting-balance reveal is per-session state: a reopened edit
    // form presents the collapsed link again, never the exposed field.
    setShowOpeningBalance(false)
  }

  // Currency resolution: with exactly one shown currency there is no
  // picker - the code shows as text and the pick seeds from it. Hidden
  // currencies are out for a new account; editing never changes an
  // account's currency, so no keep-own-value arm is needed here.
  const shownCurrencies = currencies.filter((c) => !c.is_hidden)
  const singleCurrency = shownCurrencies.length === 1 ? shownCurrencies[0].code : null
  const effectiveCurrency = isEdit ? account!.currency_code : (currencyCode ?? singleCurrency)
  // First account in its currency: the backend makes it the currency's
  // default on its own, so the form says so instead of offering the switch.
  const isFirstInCurrency =
    !isEdit && effectiveCurrency !== null && !accounts.some((a) => a.currency_code === effectiveCurrency)
  const defaultCode = isEdit ? account!.currency_code : effectiveCurrency

  const mutation = useMutation({
    mutationFn: (normOpeningBalance: string) => {
      if (isEdit) {
        return accountsApi.update(account.id, {
          name: name.trim(),
          type,
          opening_balance: normOpeningBalance,
          is_default_for_currency: isDefault,
          icon,
          color,
          note: note.trim() || null,
          exclude_from_totals: excludeFromTotals,
        })
      }
      return accountsApi.create({
        name: name.trim(),
        type,
        currency_code: effectiveCurrency!,
        opening_balance: normOpeningBalance,
        // The first-account-in-currency case sends false on purpose: the
        // backend assigns the automatic default regardless, and a switch
        // the user never saw must not force the flag.
        is_default_for_currency: isDefault,
        icon,
        color,
        note: note.trim() || null,
        exclude_from_totals: excludeFromTotals,
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['accounts'] })
      queryClient.invalidateQueries({ queryKey: ['current-balances'] })
      toast.success(isEdit ? t('toast.updated') : t('toast.created'))
      onClose()
    },
    onError: (error) => toast.error(getApiErrorMessage(error, t('toast.saveFailed'))),
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return toast.error(t('validation.nameRequired'))
    if (!isEdit && !effectiveCurrency) return toast.error(t('validation.currencyRequired'))
    // The opening balance may be left empty (today's empty payload is kept
    // as-is); a typed value must parse in the active number style.
    const normOpeningBalance = openingBalance === '' ? '' : normalizeAmountInput(openingBalance)
    if (normOpeningBalance === null) return toast.error(tCommon('validation.amountInvalid'))
    mutation.mutate(normOpeningBalance)
  }

  // Keyboard roving over the kind cards, mirroring SegmentedControl: the
  // arrows move both selection and focus, Home/End jump to the ends.
  function selectAndFocusKind(index: number) {
    setType(ACCOUNT_KIND_LIST[index].value)
    kindRefs.current[index]?.focus()
  }

  function handleKindKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const count = ACCOUNT_KIND_LIST.length
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        e.preventDefault()
        selectAndFocusKind((index + 1) % count)
        break
      case 'ArrowLeft':
      case 'ArrowUp':
        e.preventDefault()
        selectAndFocusKind(((index - 1) % count + count) % count)
        break
      case 'Home':
        e.preventDefault()
        selectAndFocusKind(0)
        break
      case 'End':
        e.preventDefault()
        selectAndFocusKind(count - 1)
        break
      case 'Enter':
      case ' ':
        e.preventDefault()
        setType(ACCOUNT_KIND_LIST[index].value)
        break
      default:
        break
    }
  }

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        className="p-6"
        title={isEdit ? t('modal.titleEdit') : t('modal.titleCreate')}
        footer={
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className={secondaryButtonClass}>{t('formActions.cancel')}</button>
            <button type="submit" form={formId} disabled={mutation.isPending} className={primaryButtonClass}>
              {mutation.isPending ? t('formActions.saving') : isEdit ? t('formActions.save') : t('formActions.create')}
            </button>
          </div>
        }
      >
        <form id={formId} onSubmit={handleSubmit} className="space-y-4">
          {!isEdit && (
            <p className="text-sm text-text-muted">{t('explainer')}</p>
          )}

          <div>
            <label htmlFor="acc-name" className={labelClass}>{t('fields.name')}</label>
            <input id="acc-name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} autoFocus={!isTouch} />
          </div>

          <div>
            <span id="acc-kind-label" className={labelClass}>{t('fields.kind')}</span>
            <div role="radiogroup" aria-labelledby="acc-kind-label" className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {ACCOUNT_KIND_LIST.map((kind, i) => {
                const selected = kind.value === type
                // Member lookup, not a kindIcon() call: the compiler lint
                // reads a resolver call into a capitalized const as a
                // component created during render.
                const Icon = kind.icon
                return (
                  <button
                    key={kind.value}
                    ref={(el) => { kindRefs.current[i] = el }}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => setType(kind.value)}
                    onKeyDown={(e) => handleKindKeyDown(e, i)}
                    className={
                      `flex flex-col items-start gap-1 rounded-sm border p-2 text-left text-xs text-text transition-colors ${controlHeightClass} ` +
                      (selected
                        ? 'border-primary bg-primary text-white'
                        : 'border-border bg-surface hover:bg-surface-hover')
                    }
                  >
                    <span className="flex items-center gap-1.5 font-medium">
                      <Icon size={14} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
                      {t(kind.labelKey)}
                    </span>
                    <span className={selected ? 'text-[11px] opacity-80' : 'text-[11px] text-text-muted'}>
                      {t(kind.hintKey)}
                    </span>
                  </button>
                )
              })}
            </div>
            <p className="mt-1 text-[11px] text-text-muted">{t('kinds.iconOnlyNote')}</p>
          </div>

          {!isEdit && shownCurrencies.length === 1 && (
            <div>
              <span className={labelClass}>{t('fields.currency')}</span>
              <p className="font-mono text-xs text-text">{effectiveCurrency}</p>
            </div>
          )}

          {!isEdit && shownCurrencies.length !== 1 && (
            <div>
              <label className={labelClass}>{t('fields.currency')}</label>
              <CurrencyPicker
                mode="single"
                value={currencyCode}
                onChange={setCurrencyCode}
                currencies={shownCurrencies}
                placeholder={t('fields.currencyPlaceholder')}
                aria-label={t('fields.currencyAria')}
                onAdd={canManageCurrencies ? () => setAddCurrencyOpen(true) : undefined}
                anchored
                className="w-full"
              />
            </div>
          )}

          {isEdit && !showOpeningBalance ? (
            <button
              type="button"
              onClick={() => setShowOpeningBalance(true)}
              className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text transition-colors touch-hit rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
            >
              {t('fields.changeStartingBalance')}
            </button>
          ) : (
            <div>
              <div className="flex items-center gap-1">
                <label htmlFor="acc-opening" className={labelClass}>{t('fields.balanceToday')}</label>
                {!isEdit && (
                  <InfoHint
                    ariaLabel={t('fields.hintAria', { field: t('fields.balanceToday') })}
                    text={t('fields.balanceTodayHint')}
                  />
                )}
              </div>
              {isEdit && (
                <p className="mb-1 text-xs text-warning-text">{t('fields.startingBalanceWarning')}</p>
              )}
              {/* text (not number): comma-decimal entry must reach the
                  submit-time parser as typed (normalizeAmountInput). */}
              <input
                id="acc-opening"
                type="text" inputMode="decimal"
                value={openingBalance}
                onChange={(e) => setOpeningBalance(e.target.value)}
                className={inputClass}
              />
            </div>
          )}

          {defaultCode !== null && !isFirstInCurrency && (
            <div className="flex items-center gap-2">
              <label className={`inline-flex items-center gap-3 text-xs text-text cursor-pointer ${controlHeightClass}`}>
                <Switch
                  checked={isDefault}
                  onChange={setIsDefault}
                  aria-label={t('fields.useFirstFor', { code: defaultCode })}
                />
                {t('fields.useFirstFor', { code: defaultCode })}
              </label>
              <InfoHint
                ariaLabel={t('fields.hintAria', { field: t('fields.useFirstFor', { code: defaultCode }) })}
                text={t('fields.defaultHint')}
              />
            </div>
          )}

          {defaultCode !== null && isFirstInCurrency && (
            <p className="text-xs text-text-muted">{t('fields.willBeDefault', { code: defaultCode })}</p>
          )}

          <IconColorPicker
            icon={icon}
            color={color}
            name={name}
            onChange={(next) => { setIcon(next.icon); setColor(next.color) }}
          />

          {/* maxLength mirrors the backend's 2000-char cap on the note. */}
          <div>
            <label htmlFor="acc-note" className={labelClass}>{t('fields.note')}</label>
            <textarea
              id="acc-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={2000}
              rows={3}
              className={inputClass}
            />
          </div>

          <label className="inline-flex items-center gap-3 text-xs text-text cursor-pointer">
            <Switch
              checked={excludeFromTotals}
              onChange={setExcludeFromTotals}
              aria-label={t('fields.excludeFromTotals')}
            />
            {t('fields.excludeFromTotals')}
          </label>
        </form>
      </Modal>
      {/* The add-currency sheet mounts AFTER the form modal: both sit at
          the shared z-modal level, so DOM order stacks it above and the
          mount-order Escape stack closes it first. The form stays mounted
          underneath - chain-closing it would destroy the typed values.
          The returned code selects the currency field; the enable already
          ran inside the sheet. */}
      {addCurrencyOpen && (
        <AddCurrenciesSheet
          mode="single"
          onPicked={setCurrencyCode}
          onClose={() => setAddCurrencyOpen(false)}
        />
      )}
    </>
  )
}
