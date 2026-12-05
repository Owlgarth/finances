import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { ArrowUpRight, CalendarClock, Plus } from 'lucide-react'
import ActionSheet, { type ActionSheetAction } from '../common/ActionSheet'
import OverflowMenu, { OVERFLOW_TRIGGER_CLASS } from '../common/OverflowMenu'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { usePermissions } from '../../hooks/usePermissions'
import { formatShortDate } from '../../utils/format'

interface Props {
  /** The day the two add actions prefill, yyyy-MM-dd. */
  date: string
  /** Full trigger register - size, display, reveal classes, focus ring -
   *  because each host slot owns how the "+" presents (a day cell's
   *  corner, a day list's action row). Defaults to the shared icon-button
   *  register. */
  className?: string
}

/** A day's add affordance: a "+" whose menu offers a new transaction and a
 *  new planned item, both prefilled with the day's date. Fine pointers get
 *  the anchored overflow menu, coarse pointers the action sheet - the same
 *  split every row action uses. Renders nothing for a viewer: adding is a
 *  writer action. */
export default function CalendarAddMenu({ date, className = OVERFLOW_TRIGGER_CLASS }: Props) {
  const { t } = useTranslation('calendar')
  const { canWrite } = usePermissions()
  const isTouch = useIsTouch()
  const navigate = useNavigate()
  const [sheetOpen, setSheetOpen] = useState(false)
  if (!canWrite) return null

  // The date words come from the date-fns locale through the shared
  // formatter - month names never come from a catalog, so the catalog
  // strings interpolate the pre-formatted label and nothing else.
  const dateLabel = formatShortDate(date)
  const label = t('add.trigger', { date: dateLabel })
  const actions: ActionSheetAction[] = [
    {
      label: t('add.transactionOn', { date: dateLabel }),
      icon: ArrowUpRight,
      onSelect: () => navigate(`/new?date=${date}`),
    },
    {
      label: t('add.plannedOn', { date: dateLabel }),
      icon: CalendarClock,
      onSelect: () => navigate(`/planned/new?date=${date}`),
    },
  ]

  return (
    <>
      {isTouch ? (
        <button
          type="button"
          aria-label={label}
          className={className}
          onClick={() => setSheetOpen(true)}
        >
          <Plus size={16} strokeWidth={1.5} aria-hidden="true" />
        </button>
      ) : (
        <OverflowMenu label={label} actions={actions} triggerClassName={className} icon={Plus} />
      )}
      {isTouch && (
        <ActionSheet open={sheetOpen} onClose={() => setSheetOpen(false)} title={label} actions={actions} />
      )}
    </>
  )
}
