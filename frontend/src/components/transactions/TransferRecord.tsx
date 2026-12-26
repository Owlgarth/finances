import { Repeat, Trash2 } from 'lucide-react'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import AmountField from './AmountField'
import DateQuickPick from '../common/DateQuickPick'
import EditableField from '../common/EditableField'
import LinkedRow from '../common/LinkedRow'
import Select from '../common/Select'
import { FieldEditorShell, Section } from './recordParts'
import { useAccounts, useCurrentBalances, useMultiCurrency } from '../../hooks/useDomain'
import { useTransferFieldSave } from '../../hooks/useTransferFieldSave'
import type { Transfer } from '../../types'
import { canRepeatTransfer, transferKind } from '../../utils/transferKind'
import { balanceSecondary } from '../../utils/accountBalance'
import { normalizeAmountInput } from '../../utils/amountInput'
import { formatAmount } from '../../utils/format'
import { destructiveButtonClass, inputClass, secondaryButtonClass } from '../common/formStyles'

/**
 * The transfer record: one content component rendered by two hosts - the
 * full-page route below 1024 (TransferRecordPage), the side panel beside
 * the list at 1024+ (the transfers list page's DetailPanel). The HOSTS
 * own data loading (the
 * transfer query, loading and not-found states), confirm chrome (the
 * delete confirm dialog), and navigation; the record owns the field rows
 * and their one-field saves. Every save flows through
 * useTransferFieldSave - a full-replace PUT of the loaded row with one
 * field replaced, no optimistic update: the row shows its saving state
 * until the refetch lands.
 */
export interface TransferRecordProps {
  /** Fully loaded transfer (the host owns the query plus loading and
   *  error states). Saves flow through useTransferFieldSave. */
  transfer: Transfer
  /** Host-derived write permission (usePermissions().canWrite at the host).
   *  Passed as a prop - not re-derived here - because the hosts already
   *  compute it for their own chrome and the record stays host-neutral.
   *  False renders every row read-only and hides the footer actions. */
  canWrite: boolean
  /** Host-neutral repeat hook: the host owns navigation (the create flow
   *  with this row as the repeat source). */
  onRepeat: (transfer: Transfer) => void
  /** Host-neutral delete hook: the host owns the confirm dialog and the
   *  return-to-list navigation. */
  onDelete: (transfer: Transfer) => void
}

export default function TransferRecord({ transfer, canWrite, onRepeat, onDelete }: TransferRecordProps) {
  const { t } = useTranslation('transfers')
  const { save, isSaving } = useTransferFieldSave(transfer)
  const { data: accounts = [] } = useAccounts(false)

  const kind = transferKind(transfer)
  const crossCurrency = transfer.from_currency_code !== transfer.to_currency_code
  // Read-only roles never edit, and a pending field save closes the
  // remaining rows too: each save is a full-replace PUT assembled from the
  // loaded row, so a second edit committed before the refetch lands would
  // revert the first. The gate only blocks opening an editor - one already
  // in progress keeps its draft and settles on its own (EditableField's
  // disabled reaches only the idle display button).
  const rowsDisabled = !canWrite || isSaving || transfer.locked

  // Balances for the two account rows and for the editors' option lists - the
  // shared current-balances entry, found by account id.
  const balances = useCurrentBalances()
  const multiCurrency = useMultiCurrency()
  const balanceOf = (accountId: number) => balances.get(accountId) ?? null

  // Option lists mirror the transfer form's derivations. The stored side
  // is appended when missing from the ACTIVE list (archived since): the
  // backend sanctions editing such rows, and a picker that silently drops
  // the current value reads as a retarget.
  const activeAccountOptions = accounts.map((a) => ({
    value: a.id,
    label: `${a.name} (${a.currency_code})`,
    secondary: balanceSecondary(balances.get(a.id), multiCurrency),
  }))
  const optionsWithStored = (id: number | null, name: string, code: string) =>
    id === null || accounts.some((a) => a.id === id)
      ? activeAccountOptions
      : [{ value: id, label: `${name} (${code})` }, ...activeAccountOptions]
  const fromOptions = optionsWithStored(transfer.from_account_id, transfer.from_account_name, transfer.from_currency_code)
  const toOptions = optionsWithStored(transfer.to_account_id, transfer.to_account_name, transfer.to_currency_code)

  const fromAmountLabel = crossCurrency
    ? t('fields.amountSent', { code: transfer.from_currency_code })
    : t('fields.amount')

  // Between workspaces the note says who else a change reaches.
  const kindNote =
    kind !== 'workspace'
      ? t(`record.kindNote.${kind}`)
      : transfer.locked
        ? t('record.workspaceNote.locked')
        : transfer.other_account_id !== null
          ? t('record.workspaceNote.linked')
          : t('record.workspaceNote.alone')

  // The side without an account: another workspace, or the person's name,
  // editable in place.
  const otherSideRow = kind === 'workspace' ? (
    <EditableField<string>
      label={transfer.from_account_id === null ? t('fields.fromWorkspace') : t('fields.toWorkspace')}
      value=""
      display={
        <span className="truncate">
          {transfer.from_account_id === null ? transfer.from_account_name : transfer.to_account_name}
        </span>
      }
      disabled
      renderEditor={() => null}
      onSave={async () => undefined}
    />
  ) : (
    <EditableField<string>
      label={kind === 'received' ? t('fields.fromPerson') : t('fields.toPerson')}
      value={transfer.counterparty}
      display={<span className="truncate">{transfer.counterparty}</span>}
      disabled={rowsDisabled}
      renderEditor={(bag) => (
        <input
          value={bag.value}
          onChange={(e) => bag.onChange(e.target.value)}
          maxLength={120} /* mirrors the backend counterparty max_length */
          {...bag.inputProps}
          className={inputClass}
        />
      )}
      onSave={(name) => {
        if ((kind === 'sent' || kind === 'received') && !name.trim()) throw new Error(t(`validation.enterPerson.${kind}`))
        return save({ counterparty: name.trim() })
      }}
    />
  )

  // Amount row commit: reject unparseable or non-positive drafts so the
  // row restores and shows its error line without a doomed PUT (the wire
  // requires gt=0). EditableField's catch prefers a plain Error's own
  // message, so the thrown translated text is what the row displays (the
  // TransactionRecord amount editor has the same shape) - the check's
  // value is the early rejection.

  return (
    <div className="space-y-6">
      {/* 1. Summary: description, the From -> To line (the type-chip
           equivalent - a transfer has no type to chip), and the amounts in
           the list row's idiom (codes always shown: the two sides may hold
           different currencies, and the list row shows them
           unconditionally too). */}
      <div className="space-y-1">
        <p className="text-base font-medium text-text break-words">
          {transfer.description || <span className="text-text-muted">{t('record.noDescription')}</span>}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-text">
            {transfer.from_account_name} → {transfer.to_account_name}
          </span>
        </div>
        <p className="text-xs text-text-muted">{kindNote}</p>
        {transfer.planned_id != null && (
          <p className="text-xs text-text-muted">
            <Trans
              ns="transfers"
              i18nKey="record.fromPlanned"
              values={{ name: transfer.planned_name ?? '' }}
              components={{
                link: (
                  <Link
                    to={`/planned/${transfer.planned_id}`}
                    className="font-medium text-primary hover:text-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                  />
                ),
              }}
            />
          </p>
        )}
        <span className="font-mono text-base whitespace-nowrap block">
          <span className="whitespace-nowrap">{formatAmount(transfer.from_amount)} {transfer.from_currency_code}</span>
          {crossCurrency && (
            <span className="block text-[10px] text-text-muted whitespace-nowrap">
              → {formatAmount(transfer.to_amount)} {transfer.to_currency_code}
            </span>
          )}
        </span>
      </div>

      {/* 2. Details: Date, Description, Amount(s). */}
      <Section title={t('record.detailsTitle')}>
        <EditableField<string>
          label={t('fields.date')}
          value={transfer.date}
          display={<span className="font-mono text-xs">{transfer.date}</span>}
          disabled={rowsDisabled}
          renderEditor={(bag) => (
            <FieldEditorShell bag={bag} escapeOnly>
              <DateQuickPick value={bag.value} onChange={bag.onChange} className="w-full" />
            </FieldEditorShell>
          )}
          onSave={(date) => save({ date })}
        />
        <EditableField<string>
          label={t('fields.description')}
          value={transfer.description}
          display={
            transfer.description ? (
              <span className="truncate">{transfer.description}</span>
            ) : (
              <span className="text-text-muted">{t('record.noDescription')}</span>
            )
          }
          disabled={rowsDisabled}
          renderEditor={(bag) => (
            <input
              value={bag.value}
              onChange={(e) => bag.onChange(e.target.value)}
              maxLength={500} /* mirrors the backend description max_length */
              {...bag.inputProps}
              className={inputClass}
            />
          )}
          onSave={(description) => save({ description: description.trim() })}
        />
        <EditableField<string>
          label={fromAmountLabel}
          value={transfer.from_amount}
          display={
            <span className="font-mono text-xs whitespace-nowrap">
              {formatAmount(transfer.from_amount)} {transfer.from_currency_code}
            </span>
          }
          disabled={rowsDisabled}
          renderEditor={(bag) => (
            <FieldEditorShell bag={bag}>
              <AmountField id="record-from-amount" label={fromAmountLabel} value={bag.value} onChange={bag.onChange} />
            </FieldEditorShell>
          )}
          onSave={(raw) => {
            const norm = normalizeAmountInput(raw)
            if (norm === null || Number(norm) <= 0) throw new Error(t('validation.enterAmount'))
            return save({ from_amount: norm })
          }}
        />
        {crossCurrency && (
          <EditableField<string>
            label={t('fields.amountReceived', { code: transfer.to_currency_code })}
            value={transfer.to_amount}
            display={
              <span className="font-mono text-xs whitespace-nowrap">
                {formatAmount(transfer.to_amount)} {transfer.to_currency_code}
              </span>
            }
            disabled={rowsDisabled}
            renderEditor={(bag) => (
              <FieldEditorShell bag={bag}>
                <AmountField
                  id="record-to-amount"
                  label={t('fields.amountReceived', { code: transfer.to_currency_code })}
                  value={bag.value}
                  onChange={bag.onChange}
                />
              </FieldEditorShell>
            )}
            onSave={(raw) => {
              const norm = normalizeAmountInput(raw)
              if (norm === null || Number(norm) <= 0) throw new Error(t('validation.enterReceived'))
              return save({ to_amount: norm })
            }}
          />
        )}
      </Section>

      {/* 3. Accounts (the Belongs-to analog): From and To, each row both
           editable and a link to that account's page. */}
      <Section title={t('record.accountsTitle')}>
        {transfer.from_account_id === null ? otherSideRow : (
        <LinkedRow<number>
          to={`/accounts/${transfer.from_account_id}`}
          linkLabel={t('record.openAccountAria', { name: transfer.from_account_name })}
          label={t('fields.fromAccount')}
          value={transfer.from_account_id}
          display={
            <span className="truncate">
              {transfer.from_account_name}
              {balanceOf(transfer.from_account_id) && (
                <span className="font-mono text-text-muted">
                  {' · '}{formatAmount(balanceOf(transfer.from_account_id)!.balance)} {balanceOf(transfer.from_account_id)!.currency_code}
                </span>
              )}
            </span>
          }
          disabled={rowsDisabled || kind === 'workspace'}
          renderEditor={(bag) => (
            <FieldEditorShell bag={bag} escapeOnly>
              <Select
                value={bag.value}
                onChange={bag.onChange}
                options={fromOptions}
                placeholder={t('fields.fromAccount')}
                aria-label={t('fields.fromAccount')}
                className="w-full"
              />
            </FieldEditorShell>
          )}
          // The save hook owns the pair -> to_amount coupling: switching a
          // side re-derives cross-currency from the effective pair's
          // currencies (active accounts, row fallback) and sends to_amount
          // by the form's rule.
          onSave={(from_account_id) => save({ from_account_id })}
        />
        )}
        {transfer.to_account_id === null ? otherSideRow : (
        <LinkedRow<number>
          to={`/accounts/${transfer.to_account_id}`}
          linkLabel={t('record.openAccountAria', { name: transfer.to_account_name })}
          label={t('fields.toAccount')}
          value={transfer.to_account_id}
          display={
            <span className="truncate">
              {transfer.to_account_name}
              {balanceOf(transfer.to_account_id) && (
                <span className="font-mono text-text-muted">
                  {' · '}{formatAmount(balanceOf(transfer.to_account_id)!.balance)} {balanceOf(transfer.to_account_id)!.currency_code}
                </span>
              )}
            </span>
          }
          disabled={rowsDisabled || kind === 'workspace'}
          renderEditor={(bag) => (
            <FieldEditorShell bag={bag} escapeOnly>
              <Select
                value={bag.value}
                onChange={bag.onChange}
                options={toOptions}
                placeholder={t('fields.toAccount')}
                aria-label={t('fields.toAccount')}
                className="w-full"
              />
            </FieldEditorShell>
          )}
          onSave={(to_account_id) => save({ to_account_id })}
        />
        )}
      </Section>

      {/* 4. Footer - writers only. Repeat/Delete are host hooks; the host
           owns the navigation and the confirm chrome. This row is the
           actions' only home (the page header carries none). On phones the
           row pins above the bottom nav (MainLayout's phone clearance) so
           the actions stay reachable without scrolling - the negative
           margin bleeds over main's phone padding, so the pinned band
           spans the viewport edge to edge. At tablet and in the desktop
           side panel the row stays in flow. */}
      {canWrite && (
        <div className="flex flex-wrap items-center gap-2 pt-1 max-sm:sticky max-sm:bottom-[calc(4.5rem+env(safe-area-inset-bottom))] max-sm:z-10 max-sm:-mx-4 max-sm:px-4 max-sm:pt-3 max-sm:pb-3 max-sm:bg-background max-sm:border-t max-sm:border-border max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:top-full max-sm:after:h-6 max-sm:after:bg-background">
          <span className="mr-auto text-xs text-text-muted">{!transfer.locked && t('record.savesHint')}</span>
          {canRepeatTransfer(transfer) && (
            <button type="button" onClick={() => onRepeat(transfer)} className={secondaryButtonClass}>
              <Repeat size={13} className="mr-1 inline" aria-hidden="true" /> {t('row.repeat')}
            </button>
          )}
          <button type="button" onClick={() => onDelete(transfer)} className={destructiveButtonClass}>
            <Trash2 size={13} className="mr-1 inline" aria-hidden="true" /> {t('row.delete')}
          </button>
        </div>
      )}
    </div>
  )
}
