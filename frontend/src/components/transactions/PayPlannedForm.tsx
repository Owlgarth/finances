import { useTranslation } from 'react-i18next'
import type { PlannedTransaction } from '../../types'
import type { usePayPlannedForm } from '../../hooks/usePlannedPayment'
import { usePlannedFieldOptions } from '../../hooks/usePlannedForm'
import { useButtonBlurGuard } from '../../hooks/useButtonBlurGuard'
import { NO_ACCOUNT } from '../../utils/accountSelect'
import AmountField from './AmountField'
import DatePicker from '../DatePicker'
import Select from '../common/Select'
import CategoryPicker from '../categories/CategoryPicker'
import { labelClass } from '../common/formStyles'
import { formatAmount, formatQuickPickDate } from '../../utils/format'

interface Props {
  form: ReturnType<typeof usePayPlannedForm>
  planned: PlannedTransaction
}

/** Body of the "Paid differently" form: what was planned, then the amount,
 *  date, account and category the payment books instead. A transfer asks
 *  for its From account and, when the receiving account is in another
 *  currency, for what arrived there. Presentational:
 *  the state, the error timing and the save live in the form hook, and the
 *  buttons belong to the host (a page footer or a panel's action row). */
export default function PayPlannedForm({ form, planned }: Props) {
  const { t } = useTranslation('planned')
  // Words the transfer form already has.
  const { t: tTransfers } = useTranslation('transfers')
  const isTransfer = planned.type === 'transfer'
  const accountLabel = isTransfer ? tTransfers('fields.from') : t('form.accountLabel')
  const accountAria = isTransfer ? tTransfers('fields.fromAccount') : t('form.accountAria')
  const toLabel = tTransfers('fields.to')
  const receivedLabel = tTransfers('fields.amountReceived', { code: form.receivedCode ?? '' })
  // The Amount error stays hidden until the field's first invalid blur -
  // but a blur that the submit or Cancel button caused is the button's own
  // action, not that blur: an error row raised by it would move the button
  // under the pointer between the press and the release.
  const isButtonBlur = useButtonBlurGuard()
  // The same option lists the planned form's pickers show: the plan's
  // stored account or category still offered when archived since, and the
  // plan's currency floating its default-flagged account first.
  const { accountOptions } = usePlannedFieldOptions(planned, planned.currency_code)
  // The payment books on the plan's own account when no override rides
  // along, so "No account" is only offered for an account-less plan: with
  // the plan holding one, a null override falls back to it, and an option
  // that silently books on that account would lie.
  // A transfer cannot leave from the account it goes to.
  const pickers = accountOptions.filter(
    (option) => !(planned.account_id != null && option.value === NO_ACCOUNT) && option.value !== planned.to_account_id,
  )
  // The currency shown is the one the payment books in: the picked
  // account's, else the plan's own. The button is locked either way - the
  // execute input has no currency override - so the one-row list never
  // opens on the disabled trigger.
  const currencies = [{ code: form.currencyCode, name: form.currencyCode, symbol: '' }]
  return (
    <div className="space-y-4">
      {/* What was planned: the amount with its code always shown, and the
          planned date as a short label, never the raw ISO date. */}
      <p className="border border-border rounded-sm px-3 py-2 font-mono text-xs text-text-muted leading-relaxed">
        {t('pay.context', {
          amount: formatAmount(planned.amount, planned.currency_code),
          date: formatQuickPickDate(planned.planned_date, 'date'),
        })}
      </p>
      <AmountField
        id="pay-planned-amount"
        label={t('form.amountLabel')}
        required
        value={form.amount}
        onChange={form.setAmount}
        currency={{
          label: t('form.currencyLabel'),
          code: form.currencyCode,
          currencies,
          // Locked: the payment books in the derived currency, whatever it
          // is - there is nothing to pick.
          onChange: () => {},
          placeholder: t('form.selectCurrency'),
          locked: true,
          ariaLabel: t('form.currencyAria'),
        }}
        error={form.errors.amount}
        inputRef={form.amountRef}
        onBlur={(e) => {
          if (!isButtonBlur(e)) form.onAmountBlur()
        }}
      />
      {form.receivedCode !== null && (
        <AmountField
          id="pay-planned-received"
          label={receivedLabel}
          required
          value={form.receivedAmount}
          onChange={form.setReceivedAmount}
          currency={{
            label: t('form.currencyLabel'),
            code: form.receivedCode,
            currencies: [{ code: form.receivedCode, name: form.receivedCode, symbol: '' }],
            onChange: () => {},
            placeholder: t('form.selectCurrency'),
            locked: true,
            ariaLabel: t('form.currencyAria'),
          }}
          error={form.errors.received}
          inputRef={form.receivedRef}
        />
      )}
      {form.currencyCode !== planned.currency_code && (
        <p role="status" className="text-xs text-text-muted">
          {t('pay.otherCurrency', { planned: planned.currency_code, code: form.currencyCode })}
        </p>
      )}
      <div>
        <label htmlFor="pay-planned-date" className={labelClass}>{t('form.dateLabel')}</label>
        <DatePicker id="pay-planned-date" value={form.date} onChange={form.setDate} />
      </div>
      {/* Account | Category, both optional: where and on what the payment
          books instead. The same side-by-side pair the planned form uses. */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="pay-planned-account" className={labelClass}>{accountLabel}</label>
          <Select
            id="pay-planned-account"
            value={form.accountId ?? NO_ACCOUNT}
            onChange={form.handleAccountChange}
            options={pickers}
            placeholder={t('form.selectAccount')}
            aria-label={accountAria}
            className="w-full"
          />
        </div>
        {isTransfer ? (
          <div className="min-w-0">
            <span className={labelClass}>{toLabel}</span>
            <p className="py-1.5 text-sm text-text truncate">{planned.to_account_name}</p>
          </div>
        ) : (
          <div>
            <label htmlFor="pay-planned-category" className={labelClass}>{t('form.categoryLabel')}</label>
            <CategoryPicker
              id="pay-planned-category"
              value={form.categoryId}
              onChange={form.setCategoryId}
              storedCategory={planned.category}
              className="w-full"
            />
          </div>
        )}
      </div>
    </div>
  )
}
