/** The unread count beside a bell. Hidden from screen readers: the control that
 *  hosts it carries the count in its own name. */
export default function NotificationBadge({ count, className = '' }: { count: number; className?: string }) {
  if (count === 0) return null
  return (
    <span
      aria-hidden="true"
      className={`min-w-[16px] h-4 px-1 rounded-sm bg-primary text-white dark:text-background text-[10px] font-mono inline-flex items-center justify-center ${className}`}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}
