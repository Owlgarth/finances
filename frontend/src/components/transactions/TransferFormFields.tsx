import { useEffect, useId, useRef, useState, type FocusEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle } from 'lucide-react'
import Select from '../common/Select'
import Disclosure from '../common/Disclosure'
import type { UseTransferFormReturn } from '../../hooks/useTransferForm'
import { useTransferPeople } from '../../hooks/useTransferPeople'
import { useAccountOptions } from '../accounts/accountOptions'
import { useButtonBlurGuard } from '../../hooks/useButtonBlurGuard'
import { inputClass, labelClass } from '../common/formStyles'

interface Props {
  /** The transfer form hook's full return value (host-agnostic, like
   *  TransactionFormFields: the host owns the shared type/amount/date
   *  rows and the footer; this component renders the From/To pair and
   *  the More-details disclosure). */
  form: UseTransferFormReturn
  /** True after the host observed a failed submit: every field error
   *  shows (first-pick-then-keystroke otherwise). */
  showAllErrors?: boolean
  /** Bumped by the host after a failed submit whose first invalid field
   *  lives inside this component - focuses it. 0 = no request. */
  focusInvalidTick?: number
}

/** The /new transfer field layout: the choice of where the money goes with
 *  a line on when to use each, the From and To sides next to each other (an
 *  account select, here or in another workspace, or the name of a person), then a More-details disclosure
 *  holding the description, the cross-currency received amount, and the
 *  implied-rate line. The date and the sent amount never render here - the
 *  page's shared rows own both. No autoFocus (the shared amount row owns initial focus). */
export default function TransferFormFields({ form, showAllErrors = false, focusInvalidTick = 0 }: Props) {
  const { t } = useTranslation('transfers')
  const { t: tTransactions } = useTranslation('transactions')
  // The disclosure label lives in the transactions namespace - the same
  // key the transaction form's More-details disclosure uses (one label
  // per concept, no transfers-namespace duplicate). Hoisted per the
  // aliased-t rule.
  const moreDetailsLabel = tTransactions('form.moreDetails')

  const [detailsUserOpen, setDetailsUserOpen] = useState(false)
  // Derived-until-touched: a cross-currency transfer puts a REQUIRED field
  // inside the disclosure, so it opens itself when one appears - unless
  // the user closed it on purpose.
  const [userClosedDetails, setUserClosedDetails] = useState(false)
  const [touched, setTouched] = useState({ from: false, to: false, person: false, toAmount: false })

  // Save-and-add-another clears the form without a remount (the page keys
  // this component on sessionKey, which a reset does not change), so the
  // touched map follows the hook's reset tick: the fresh form's errors
  // wait for their own picks and blurs, exactly like the host's
  // showAllErrors reset. Render-adjust (setState during render, the
  // sanctioned shape for resets no single event handler observes): the
  // write lands on the consumed tick, so it disproves its own guard on
  // the re-render and StrictMode is idempotent for free; a sessionKey
  // remount re-initializes both states.
  const [consumedResetCount, setConsumedResetCount] = useState(form.resetCount)
  if (consumedResetCount !== form.resetCount) {
    setConsumedResetCount(form.resetCount)
    setTouched({ from: false, to: false, person: false, toAmount: false })
  }

  // The person and the received amount are the blur-latched fields here (From
  // and To latch on their picks, which a window switch cannot fire). Only a real
  // USER blur latches it. Three blurs are not that:
  // - one a form button caused: pressing Save or Cancel is the button's
  //   own action, and an error row raised by it would move the button
  //   between the press and the release;
  // - one that lands while the document has lost focus: a window or
  //   browser-chrome switch blurs the field without the user doing
  //   anything here (hasFocus is false exactly while focus sits outside
  //   the document);
  // - one the page's own focus moves fire before any user input: a
  //   failed submit can drop focus into this input programmatically (the
  //   focus-first-invalid effect), and a blur that precedes any user
  //   input is a machinery blur, not a field exit.
  const isButtonBlur = useButtonBlurGuard()
  const userInteractedRef = useRef(false)
  useEffect(() => {
    const mark = () => {
      userInteractedRef.current = true
    }
    document.addEventListener('pointerdown', mark, true)
    document.addEventListener('keydown', mark, true)
    return () => {
      document.removeEventListener('pointerdown', mark, true)
      document.removeEventListener('keydown', mark, true)
    }
  }, [])
  const markTouched = (key: 'person' | 'toAmount', e: FocusEvent<HTMLElement>) => {
    if (!document.hasFocus()) return
    if (!userInteractedRef.current) return
    if (isButtonBlur(e)) return
    setTouched((prev) => ({ ...prev, [key]: true }))
  }

  const showFrom = touched.from || showAllErrors
  const showTo = touched.to || showAllErrors
  const showToAmount = touched.toAmount || showAllErrors
  const detailsOpen =
    detailsUserOpen ||
    (form.crossCurrency && !userClosedDetails) ||
    (showAllErrors && !!form.errors.toAmount && !userClosedDetails)

  // Select exposes no ref; the focusable cell is a tabIndex={-1} wrapper
  // (one Tab reaches the trigger).
  const fromCellRef = useRef<HTMLDivElement | null>(null)
  const toCellRef = useRef<HTMLDivElement | null>(null)
  const toAmountRef = useRef<HTMLInputElement | null>(null)
  const personRef = useRef<HTMLInputElement | null>(null)
  const id = useId()
  const { names } = useTransferPeople()
  const lastFocusTick = useRef(0)

  // Focus the first invalid hosted field after a failed submit (the save
  // button lives in the page footer on /new; the modal host never bumps
  // the tick). One-shot ref latch - consumed, never re-fired for the same
  // tick. DOM-only effect.
  useEffect(() => {
    if (focusInvalidTick === lastFocusTick.current) return
    lastFocusTick.current = focusInvalidTick
    if (form.errors.from) fromCellRef.current?.focus()
    else if (form.errors.to) toCellRef.current?.focus()
    else if (form.errors.person) personRef.current?.focus()
    else if (form.errors.toAmount) toAmountRef.current?.focus()
  }, [focusInvalidTick, form.errors])

  // One shared account option builder (components/accounts/accountOptions):
  // kind icon leading, plain name, balance secondary with the currency code
  // only in multi-currency workspaces. A side is a real account or a named
  // person, so the list carries no "No account" sentinel; From and To
  // share the one list.
  const { options: accountOptions } = useAccountOptions()
  const fromError = showFrom ? form.errors.from : undefined
  const toError = showTo ? form.errors.to : undefined
  const destinationOptions = form.destinations.map((d) => ({
    value: d.account_id,
    label: `${d.workspace_name}: ${d.account_name}`,
    secondary: d.currency_code,
  }))

  const personError = touched.person || showAllErrors ? form.errors.person : undefined
  const toAmountError = showToAmount ? form.errors.toAmount : undefined

  // Stands in for the side without an account.
  const personField = (
    <div>
      <label htmlFor={`${id}-person`} className={labelClass}>
        {form.kind === 'received' ? t('fields.fromPerson') : t('fields.toPerson')}
      </label>
      <input
        ref={personRef}
        id={`${id}-person`}
        value={form.person}
        onChange={(e) => form.setPerson(e.target.value)}
        onBlur={(e) => markTouched('person', e)}
        list={`${id}-people`}
        maxLength={120} /* mirrors the backend counterparty max_length */
        autoComplete="off"
        placeholder={t('fields.personPlaceholder')}
        aria-invalid={!!personError}
        aria-describedby={personError ? `${id}-person-error` : undefined}
        className={inputClass}
      />
      <datalist id={`${id}-people`}>
        {names.map((name) => <option key={name} value={name} />)}
      </datalist>
      {personError && (
        <div id={`${id}-person-error`} role="alert" className="mt-1 flex items-center gap-1 text-[11px] text-negative font-medium">
          <AlertCircle size={12} className="shrink-0" aria-hidden="true" />
          <span>{personError}</span>
        </div>
      )}
    </div>
  )

  return (
    <div className="space-y-4">
      <fieldset>
        <legend className={labelClass}>{t('kind.legend')}</legend>
        <div className="border border-border divide-y divide-border">
          {form.kinds.map((kind) => (
            <label
              key={kind}
              className={`flex items-start gap-2.5 px-3 py-2 max-sm:py-3 cursor-pointer transition-colors hover:bg-surface-hover has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-border-focus ${
                form.kind === kind ? 'bg-surface-hover' : 'bg-surface'
              }`}
            >
              <input
                type="radio"
                name={`${id}-kind`}
                checked={form.kind === kind}
                onChange={() => form.setKind(kind)}
                className="mt-0.5 shrink-0 accent-primary outline-hidden"
              />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-text">{t(`kind.${kind}.label`)}</span>
                {/* Phones explain only the picked option, so the fields stay on the first screen. */}
                <span className={`block text-[11px] leading-relaxed text-text-muted ${form.kind === kind ? '' : 'max-sm:hidden'}`}>
                  {t(`kind.${kind}.hint`)}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid grid-cols-2 gap-3">
        {form.kind === 'received' ? personField : (
        <div
          ref={fromCellRef}
          tabIndex={-1}
          className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
        >
          <label className={labelClass}>{t('fields.from')}</label>
          <Select
            value={form.fromId}
            onChange={(v) => {
              form.setFromId(v)
              // A pick is the select-flavored "blurred": errors surface
              // from the first change on.
              setTouched((p) => ({ ...p, from: true }))
            }}
            options={accountOptions}
            placeholder={t('fields.fromAccount')}
            aria-label={t('fields.fromAccount')}
            error={fromError}
            className="w-full"
          />
        </div>
        )}
        {form.kind === 'sent' ? personField : (
        <div
          ref={toCellRef}
          tabIndex={-1}
          className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
        >
          <label className={labelClass}>{t('fields.to')}</label>
          <Select
            value={form.kind === 'workspace' ? form.otherId : form.toId}
            onChange={(v) => {
              if (form.kind === 'workspace') form.setOtherId(v)
              else form.setToId(v)
              // A pick is the select-flavored "blurred": errors surface
              // from the first change on.
              setTouched((p) => ({ ...p, to: true }))
            }}
            options={form.kind === 'workspace' ? destinationOptions : accountOptions}
            placeholder={t('fields.toAccount')}
            aria-label={t('fields.toAccount')}
            error={toError}
            className="w-full"
          />
        </div>
        )}
      </div>

      <Disclosure
        title={moreDetailsLabel}
        open={detailsOpen}
        onToggle={() => {
          if (detailsOpen) {
            setDetailsUserOpen(false)
            setUserClosedDetails(true)
          } else {
            setDetailsUserOpen(true)
            setUserClosedDetails(false)
          }
        }}
      >
        <div className="space-y-4 pt-1">
          <div>
            <label htmlFor="transfer-description" className={labelClass}>{t('fields.description')}</label>
            <input
              id="transfer-description"
              value={form.description}
              onChange={(e) => form.setDescription(e.target.value)}
              className={inputClass}
            />
          </div>
          {form.crossCurrency && (
            <div>
              <label htmlFor="transfer-to-amount" className={labelClass}>
                {t('fields.amountReceived', { code: form.toAccount?.currency_code ?? '' })}
              </label>
              {/* text (not number): comma-decimal typing must be received
                  as text and parsed at submit. */}
              <input
                ref={toAmountRef}
                id="transfer-to-amount"
                type="text"
                inputMode="decimal"
                value={form.toAmount}
                onChange={(e) => form.setToAmount(e.target.value)}
                onBlur={(e) => markTouched('toAmount', e)}
                className={inputClass}
              />
              {/* The error row renders only when shown, so the implied-rate
                  line below sits at the input's natural height until an
                  error appears - which shifts it down by the row's height,
                  deliberate, not a slot to re-add. */}
              {toAmountError && (
                <div role="alert" className="mt-1 flex items-center gap-1 text-[11px] text-negative font-medium">
                  <AlertCircle size={12} className="shrink-0" />
                  <span>{toAmountError}</span>
                </div>
              )}
            </div>
          )}
          {form.impliedRate && (
            <p className="text-xs text-text-muted font-mono">
              {t('impliedRate', { from: form.fromAccount?.currency_code ?? '', rate: form.impliedRate, to: form.toAccount?.currency_code ?? '' })}
            </p>
          )}
        </div>
      </Disclosure>
    </div>
  )
}
