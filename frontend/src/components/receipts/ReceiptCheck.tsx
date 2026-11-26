import { useId, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useEnabledCurrencies, useWorkspaceCategories } from '../../hooks/useDomain'
import { useTransactionForm, type UseTransactionFormReturn } from '../../hooks/useTransactionForm'
import FormPage from '../layout/FormPage'
import TransactionFormFields, { type TransactionFormKey } from '../transactions/TransactionFormFields'
import CheckField from './CheckField'
import ReceiptImage from './ReceiptImage'
import {
  isLowRead,
  liveSummary,
  mapReceiptToSeed,
  type FieldSource,
  type ReadField,
  type SeedCategory,
  type SeedField,
} from '../../utils/receiptMapping'
import type { ParsedReceipt, ReceiptDetail } from '../../types'

interface Props {
  receipt: ReceiptDetail
}

interface BodyProps {
  receipt: ReceiptDetail
  result: ParsedReceipt
  enabledCurrencyCodes: string[]
  categories: readonly SeedCategory[]
}

/** Which seed fields one wrapper of the fields component carries. The amount
 *  row renders as one unit with its currency button, so both flags sit on it. */
const WRAPPER_FIELDS = {
  amount: ['amount', 'currencyCode'],
  date: ['date'],
  description: ['description'],
  items: ['items'],
} satisfies Record<TransactionFormKey, readonly ReadField[]>

export default function ReceiptCheck({ receipt }: Props) {
  const { t } = useTranslation('transactions')
  const navigate = useNavigate()
  const currencies = useEnabledCurrencies()
  const categories = useWorkspaceCategories()
  const currencyList = currencies.data
  const categoryList = categories.data
  const result = receipt.result
  const enabledCurrencyCodes = useMemo(() => currencyList?.map((c) => c.code) ?? [], [currencyList])
  // The enabled currencies decide which read currency the form can book, and the
  // categories where a suggested category lands. The form hook reads its seed on
  // the seeding pass only, so the form mounts once, with the final seed in hand.
  const seeded = currencyList !== undefined && categoryList !== undefined && result !== null
  return (
    <FormPage title={t('receipts.stepReady')} onClose={() => navigate('/receipts')}>
      <ReceiptImage receiptId={receipt.id} mode="strip" />
      {seeded && (
        <ReceiptCheckBody
          key={receipt.id}
          receipt={receipt}
          result={result}
          enabledCurrencyCodes={enabledCurrencyCodes}
          categories={categoryList}
        />
      )}
    </FormPage>
  )
}

function ReceiptCheckBody({ receipt, result, enabledCurrencyCodes, categories }: BodyProps) {
  const { t } = useTranslation('transactions')
  const seed = useMemo(
    () => mapReceiptToSeed(result, receipt.suggestions, enabledCurrencyCodes, categories),
    [result, receipt.suggestions, enabledCurrencyCodes, categories],
  )
  // Per-field sources live here, beside the form: the form hook takes plain
  // values and knows nothing about where they came from.
  const [sources, setSources] = useState(seed.sources)
  const [receiptChecked, setReceiptChecked] = useState(false)
  const form = useTransactionForm({
    open: true,
    initialValues: seed.values,
    saveAsReceipt: { receiptId: receipt.id },
  })
  const hintBase = useId()

  const current: Record<Exclude<SeedField, 'items'>, string | number | null> = {
    description: form.description,
    date: form.date,
    currencyCode: form.currencyCode,
    amount: form.amount,
    categoryId: form.categoryId,
    accountId: form.accountId,
  }
  // A source shows only while its field still holds the seeded value. The wrapped
  // setters below retire it on every user edit, but the form also writes some fields
  // behind them (a frequent-description pick fills the category and the account), and
  // a replaced value is the user's, not the receipt's.
  const sourceOf = (field: SeedField): FieldSource | undefined => {
    const source = sources[field]
    if (source === undefined || field === 'items') return source
    const seededValue = seed.values[field]
    return seededValue !== undefined && current[field] !== seededValue ? undefined : source
  }
  // The to-check number is the list's count minus what was cleared, so the two agree.
  const counts = liveSummary(result, sourceOf)

  // An edit makes the value the user's: its source goes with it.
  const retire = (...fields: SeedField[]) =>
    setSources((prev) => {
      if (fields.every((field) => prev[field] === undefined)) return prev
      const next = { ...prev }
      for (const field of fields) delete next[field]
      return next
    })
  // "It is correct" keeps the value and accepts it as read.
  const accept = (...fields: SeedField[]) =>
    setSources((prev) => {
      const next = { ...prev }
      for (const field of fields) next[field] = 'read'
      return next
    })
  // The action needs a value it can call correct.
  const invalid = (field: SeedField): boolean =>
    field === 'description'
      ? Boolean(form.errors.description)
      : field === 'amount'
        ? Boolean(form.errors.amount)
        : field === 'currencyCode'
          ? Boolean(form.errors.currencyCode)
          : false

  // The mapping turns each warning code into a catalog key. The defaultValue
  // overload is the one form in which a computed key compiles.
  const warnLabel = (key: string) => t(key, { defaultValue: key })
  // Why a field is flagged: the sentence for an unsure read, then the sentence of
  // every warning about the field. Whole sentences joined by one space: each stays
  // one translation.
  const messagesFor = (field: ReadField): string[] => [
    ...(isLowRead(result, field) ? [t('receipts.check.lowConfidence')] : []),
    ...seed.warnings.filter((w) => w.field === field).map((w) => warnLabel(w.key)),
  ]

  const noItems = (seed.values.rows?.length ?? 0) === 0
  const wrapField = (key: TransactionFormKey, content: ReactNode): ReactNode => {
    // With no items read there is no items field to check: its warnings are shown
    // with the ones about the whole receipt.
    if (key === 'items' && noItems) return content
    const flagged = WRAPPER_FIELDS[key].filter((field) => sourceOf(field) === 'check')
    return (
      <CheckField
        flag={flagged.length > 0}
        message={flagged.flatMap(messagesFor).join(' ')}
        hintId={`${hintBase}-${key}`}
        correctDisabled={flagged.some(invalid)}
        onCorrect={() => accept(...flagged)}
      >
        {content}
      </CheckField>
    )
  }
  const describedBy = (key: TransactionFormKey): string | undefined =>
    WRAPPER_FIELDS[key].some((field) => sourceOf(field) === 'check') ? `${hintBase}-${key}` : undefined

  const receiptWarnings = seed.warnings.filter(
    (w) => w.field === 'receipt' || (w.field === 'items' && noItems),
  )
  const receiptMessage = receiptWarnings.map((w) => warnLabel(w.key)).join(' ')
  const receiptFlagged = receiptWarnings.length > 0 && !receiptChecked
  const acceptReceipt = () => {
    setReceiptChecked(true)
    if (noItems) retire('items')
  }
  // The whole-receipt note has no field to keep on the page: once accepted it
  // leaves, instead of leaving an empty box in the column.
  const receiptBlock = receiptFlagged && (
    <CheckField flag={receiptFlagged} message={receiptMessage} onCorrect={acceptReceipt}>
      <span className="sr-only">{t('receipts.check.wholeReceipt')}</span>
    </CheckField>
  )

  // The form's user seams, wrapped: each edit retires that field's source.
  const fieldsForm: UseTransactionFormReturn = {
    ...form,
    setDate: (v) => {
      form.setDate(v)
      retire('date')
    },
    setDescription: (v) => {
      form.setDescription(v)
      retire('description')
    },
    setAmount: (v) => {
      form.setAmount(v)
      retire('amount')
    },
    setCurrencyCode: (v) => {
      form.setCurrencyCode(v)
      retire('currencyCode')
    },
    setCategoryId: (v) => {
      form.setCategoryId(v)
      retire('categoryId')
    },
    setPendingRows: (v) => {
      form.setPendingRows(v)
      retire('items')
    },
    handleAccountChange: (v) => {
      form.handleAccountChange(v)
      retire('accountId')
    },
    applySuggestion: (s) => {
      form.applySuggestion(s)
      retire('description')
    },
  }

  return (
    <div className="flex flex-col gap-4 pt-4 max-sm:px-4 max-sm:pb-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-muted">
        <span>
          {t('receipts.check.summaryRead')} <span className="font-mono text-text">{counts.read}</span>
        </span>
        <span>
          {t('receipts.check.summaryToCheck')}{' '}
          <span className={`font-mono ${counts.toCheck > 0 ? 'text-warning-text' : 'text-text'}`}>
            {counts.toCheck}
          </span>
        </span>
      </div>
      {receiptBlock}
      <div className="space-y-4">
        <TransactionFormFields
          key={form.sessionKey}
          form={fieldsForm}
          wrapField={wrapField}
          fieldDescribedBy={{
            amount: describedBy('amount'),
            date: describedBy('date'),
            description: describedBy('description'),
          }}
          hideAdjustment
        />
      </div>
    </div>
  )
}
