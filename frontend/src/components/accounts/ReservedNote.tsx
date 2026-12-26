import { useTranslation } from 'react-i18next'
import { formatAmount, subtractAmounts } from '../../utils/format'

interface Props {
  /** What the account (or the total) holds today. */
  balance: string
  /** What records dated after today will take from it. */
  reserved?: string
  /** What records dated after today will bring; shown only where it is passed. */
  incoming?: string
}

const isZero = (amount: string) => subtractAmounts(amount, '0') === '0.00'

/** The line under a balance that says how much of it later-dated records
 *  already claim, and what is left to use. Renders nothing without any. */
export default function ReservedNote({ balance, reserved = '0', incoming = '0' }: Props) {
  const { t } = useTranslation('common')
  const parts: { text: string; short?: boolean }[] = []
  if (!isZero(reserved)) {
    const available = subtractAmounts(balance, reserved)
    parts.push(
      { text: t('later.reserved', { amount: formatAmount(reserved) }) },
      { text: t('later.available', { amount: formatAmount(available) }), short: available.startsWith('-') },
    )
  }
  if (!isZero(incoming)) parts.push({ text: t('later.incoming', { amount: formatAmount(incoming) }) })
  if (parts.length === 0) return null
  return (
    <span className="flex flex-wrap gap-x-1.5 font-sans text-xs tabular-nums text-text-muted" title={t('later.hint')}>
      {parts.map(({ text, short }, i) => (
        <span key={text} className="whitespace-nowrap">
          <span className={short ? 'text-negative-text' : undefined}>{text}</span>
          {i < parts.length - 1 && ' ·'}
        </span>
      ))}
    </span>
  )
}
