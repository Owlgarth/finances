import { useTranslation } from 'react-i18next'
import { todayIsoDate } from '../../utils/dates'

interface Props {
  /** The record's date, yyyy-MM-dd. */
  date: string
  /** Money that will arrive, not leave. */
  incoming?: boolean
}

/** Marks a record dated after today: its money is not in the balance change
 *  yet, only reserved (going out) or expected (coming in). */
export default function FutureBadge({ date, incoming = false }: Props) {
  const { t } = useTranslation('common')
  if (date <= todayIsoDate()) return null
  return (
    <span
      title={t('later.hint')}
      className="shrink-0 rounded-sm border border-border px-1 font-mono text-[9px] uppercase tracking-wider text-text-muted"
    >
      {incoming ? t('later.incomingBadge') : t('later.reservedBadge')}
    </span>
  )
}
