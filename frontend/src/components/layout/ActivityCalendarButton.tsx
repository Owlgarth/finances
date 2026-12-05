import { Link } from 'react-router-dom'
import { CalendarDays } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { iconButtonClass } from '../common/formStyles'

/** The Activity tab row's trailing button to the calendar. The icon shows
 *  at every width, the text label from 640 px, and the accessible name
 *  carries at every width too. Sits after the Receipts button, whose
 *  ml-auto holds the row's end. */
export default function ActivityCalendarButton() {
  const { t } = useTranslation('nav')
  return (
    <Link to="/calendar" aria-label={t('calendar')} className={`${iconButtonClass} gap-1.5 px-2`}>
      <CalendarDays size={14} strokeWidth={1.5} aria-hidden="true" />
      <span className="hidden sm:inline text-xs font-medium" aria-hidden="true">
        {t('calendar')}
      </span>
    </Link>
  )
}
