import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle } from 'lucide-react'
import SegmentedControl from '../common/SegmentedControl'
import Select from '../common/Select'
import { useAccountOptions } from '../accounts/accountOptions'
import { useAccounts } from '../../hooks/useDomain'
import { useTransferPeople } from '../../hooks/useTransferPeople'
import type { SelectOption } from '../common/Select'
import type { missingSide, TransferSide } from '../../utils/transferSide'
import { inputClass, labelClass } from '../common/formStyles'

interface Props {
  fromId: number | null
  onFromChange: (accountId: number) => void
  side: TransferSide
  onSideChange: (side: TransferSide) => void
  /** What a failed submit found missing; null shows no error. */
  missing: ReturnType<typeof missingSide>
  /** Accounts the row already has that the active list no longer holds. */
  storedOptions?: SelectOption<number>[]
}

/** From and To of a planned or recurring transfer: an account of the
 *  workspace, or the name of a person. Takes the place of the Account and
 *  Category pair. */
export default function TransferSideFields({ fromId, onFromChange, side, onSideChange, missing, storedOptions = [] }: Props) {
  const { t } = useTranslation('planned')
  // Words the transfer form already has.
  const { t: tTransfers } = useTranslation('transfers')
  const id = useId()
  const { names } = useTransferPeople()
  const { data: accounts = [] } = useAccounts(false)
  const { options } = useAccountOptions()
  const active = new Set(options.map((option) => option.value))
  const accountOptions = [...storedOptions.filter((option) => !active.has(option.value)), ...options]
  const codeOf = (accountId: number | null) => accounts.find((account) => account.id === accountId)?.currency_code
  const toCode = side.kind === 'own' ? codeOf(side.toAccountId) : undefined
  const fromCode = codeOf(fromId)
  const error = missing && t(`form.transferMissing.${missing}`)
  const kindLegend = tTransfers('kind.legend')
  const ownLabel = tTransfers('kind.own.label')
  const sentLabel = tTransfers('kind.sent.label')
  const fromLabel = tTransfers('fields.from')
  const fromAria = tTransfers('fields.fromAccount')
  const toLabel = tTransfers('fields.to')
  const toAria = tTransfers('fields.toAccount')
  const personLabel = tTransfers('fields.toPerson')
  const personPlaceholder = tTransfers('fields.personPlaceholder')

  return (
    <div className="space-y-4">
      <div>
        <label className={labelClass}>{kindLegend}</label>
        <SegmentedControl
          value={side.kind}
          onChange={(kind) => onSideChange({ ...side, kind })}
          aria-label={kindLegend}
          options={[{ value: 'own', label: ownLabel }, { value: 'sent', label: sentLabel }]}
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor={`${id}-from`} className={labelClass}>{fromLabel} <span className="text-negative">*</span></label>
          <Select
            id={`${id}-from`}
            value={fromId}
            onChange={(value) => { if (value !== null) onFromChange(value) }}
            options={accountOptions}
            placeholder={fromAria}
            aria-label={fromAria}
            className="w-full"
          />
        </div>
        {side.kind === 'own' ? (
          <div>
            <label htmlFor={`${id}-to`} className={labelClass}>{toLabel} <span className="text-negative">*</span></label>
            <Select
              id={`${id}-to`}
              value={side.toAccountId}
              onChange={(toAccountId) => onSideChange({ ...side, toAccountId })}
              options={accountOptions}
              placeholder={toAria}
              aria-label={toAria}
              className="w-full"
            />
          </div>
        ) : (
          <div>
            <label htmlFor={`${id}-person`} className={labelClass}>{personLabel} <span className="text-negative">*</span></label>
            <input
              id={`${id}-person`}
              value={side.person}
              onChange={(e) => onSideChange({ ...side, person: e.target.value })}
              list={`${id}-people`}
              maxLength={120} /* mirrors the backend counterparty max_length */
              autoComplete="off"
              placeholder={personPlaceholder}
              className={inputClass}
            />
            <datalist id={`${id}-people`}>
              {names.map((name) => <option key={name} value={name} />)}
            </datalist>
          </div>
        )}
      </div>
      {error && (
        <div role="alert" className="flex items-center gap-1 text-[11px] font-medium text-negative">
          <AlertCircle size={12} className="shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}
      {fromCode && toCode && fromCode !== toCode && (
        <p className="text-xs text-text-muted">{t('form.transferRateHint', { code: toCode })}</p>
      )}
    </div>
  )
}
