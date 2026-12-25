import { useId, useState } from 'react'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import Select from '../common/Select'
import Switch from '../common/Switch'
import { iconButtonClass, inputClass, labelClass, secondaryButtonClass } from '../common/formStyles'
import { SkeletonRows } from '../common/Skeleton'
import { useWorkspace } from '../../contexts/WorkspaceContext'
import { useNotificationSettings, useSaveNotificationSettings } from '../../hooks/useNotifications'
import type { NotificationKind, NotificationLimits, NotificationRule } from '../../types'
import { stepText } from '../../utils/notifications'

const KINDS: readonly NotificationKind[] = ['payment_due', 'overdue', 'income_due', 'budget_limit', 'low_balance']

const CHANNELS = ['in_app', 'email'] as const

interface StepsProps {
  kind: NotificationKind
  limits: NotificationLimits
  steps: number[]
  onChange: (steps: number[]) => void
}

/** The moments one kind fires at: a removable chip per moment and a small form
 *  that adds one. A kind with a single moment shows a plain number instead. */
function StepsEditor({ kind, limits, steps, onChange }: StepsProps) {
  const { t } = useTranslation('notifications')
  const id = useId()
  const [draft, setDraft] = useState('')
  const [unit, setUnit] = useState<'days' | 'hours'>('days')
  const [error, setError] = useState('')
  const isTime = limits.unit === 'hours_before' || limits.unit === 'hours_after'
  const single = limits.max_steps === 1
  const factor = isTime && unit === 'days' ? 24 : 1

  // Whole numbers only; the allowed range is said in the unit on screen.
  const read = (text: string): number | null => {
    const value = /^\d+$/.test(text.trim()) ? Number(text) * factor : NaN
    if (value >= limits.minimum && value <= limits.maximum) return value
    setError(
      t('settings.stepRange', {
        min: Math.ceil(limits.minimum / factor),
        max: Math.floor(limits.maximum / factor),
      }),
    )
    return null
  }

  if (single) {
    return (
      <div>
        <label htmlFor={id} className={labelClass}>{t(`settings.stepsLabel.${kind}`)}</label>
        <input
          key={steps[0]}
          id={id}
          type="text"
          inputMode="numeric"
          defaultValue={steps[0]}
          className={`${inputClass} w-20!`}
          aria-invalid={!!error}
          onChange={() => setError('')}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
          onBlur={(e) => {
            const value = read(e.currentTarget.value)
            if (value !== null && value !== steps[0]) onChange([value])
          }}
        />
        {error && <p role="alert" className="mt-1 text-xs text-negative-text">{error}</p>}
      </div>
    )
  }

  const add = () => {
    const value = read(draft)
    if (value === null) return
    setDraft('')
    if (!steps.includes(value)) onChange([...steps, value].sort((a, b) => a - b))
  }

  return (
    <div>
      <p className={labelClass}>{t(`settings.stepsLabel.${kind}`)}</p>
      <ul className="flex flex-wrap gap-2 mb-2">
        {[...steps].sort((a, b) => (limits.unit === 'hours_before' ? b - a : a - b)).map((step) => {
          const text = stepText(limits.unit, step, t)
          return (
            <li key={step} className="inline-flex items-center border border-border bg-surface-muted pl-2 text-xs text-text">
              {text}
              <button
                type="button"
                // The last moment stays: switching the notification off is what the switches do.
                disabled={steps.length === 1}
                aria-label={t('settings.removeStep', { step: text })}
                onClick={() => onChange(steps.filter((s) => s !== step))}
                className={`${iconButtonClass} px-2 disabled:opacity-30 disabled:cursor-not-allowed`}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </li>
          )
        })}
      </ul>
      {steps.length < limits.max_steps && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => { e.preventDefault(); add() }}
        >
          <input
            type="text"
            inputMode="numeric"
            value={draft}
            onChange={(e) => { setDraft(e.target.value); setError('') }}
            aria-label={t('settings.newStep')}
            aria-invalid={!!error}
            className={`${inputClass} w-20!`}
          />
          {isTime ? (
            <Select<'days' | 'hours'>
              value={unit}
              onChange={(next) => { setUnit(next); setError('') }}
              options={[
                { value: 'days', label: t('settings.days') },
                { value: 'hours', label: t('settings.hours') },
              ]}
              aria-label={t('settings.unit')}
              className="w-28"
            />
          ) : (
            <span className="text-xs text-text-muted">%</span>
          )}
          <button type="submit" disabled={!draft.trim()} className={secondaryButtonClass}>
            {t('settings.addStep')}
          </button>
        </form>
      )}
      {error && <p role="alert" className="mt-1 text-xs text-negative-text">{error}</p>}
      {limits.unit === 'hours_before' && (
        <p className="mt-2 text-xs text-text-muted">{t('settings.zeroHint')}</p>
      )}
    </div>
  )
}

/** Settings → Notifications: what to be notified about, how long before, where. */
export default function NotificationSettingsSection() {
  const { t } = useTranslation('notifications')
  const id = useId()
  const { workspaces } = useWorkspace()
  const { data: settings, isError } = useNotificationSettings()
  const { mutate: save } = useSaveNotificationSettings()

  if (isError) return <p className="text-sm text-negative-text">{t('loadFailed')}</p>
  if (!settings) return <SkeletonRows />

  const saveRule = (kind: NotificationKind, change: Partial<NotificationRule>) =>
    save({ rules: { [kind]: { ...settings.rules[kind], ...change } } })

  const zones = Intl.supportedValuesOf('timeZone')
  // A browser may report a zone its own list spells differently.
  if (settings.timezone && !zones.includes(settings.timezone)) zones.unshift(settings.timezone)

  return (
    <div>
      <p className="text-sm text-text-muted mb-4">{t('settings.intro')}</p>
      {!settings.can_email && (
        <p className="text-sm text-text bg-warning-bg border border-border px-3 py-2 mb-4">
          {t('settings.verifyEmail')}
        </p>
      )}

      <div className="border border-border divide-y divide-border">
        {KINDS.map((kind) => {
          const rule = settings.rules[kind]
          const isOn = rule.in_app || rule.email
          return (
            <section key={kind} className="p-4" aria-labelledby={`${id}-${kind}`}>
              <h3 id={`${id}-${kind}`} className="text-sm font-medium text-text">{t(`settings.kind.${kind}`)}</h3>
              <p className="text-xs text-text-muted mt-0.5">{t(`settings.hint.${kind}`)}</p>
              <div className="flex flex-wrap gap-x-6 gap-y-2 mt-3">
                {CHANNELS.map((channel) => (
                  <label key={channel} className="inline-flex items-center gap-2 text-xs text-text pointer-coarse:min-h-[44px]">
                    <Switch
                      checked={rule[channel]}
                      disabled={channel === 'email' && !settings.can_email && !rule.email}
                      onChange={(on) => saveRule(kind, { [channel]: on })}
                      aria-label={t(`settings.channelAria.${channel}`, { kind: t(`settings.kind.${kind}`) })}
                    />
                    {t(`settings.channel.${channel}`)}
                  </label>
                ))}
              </div>
              {isOn && (
                <div className="mt-3">
                  <StepsEditor
                    kind={kind}
                    limits={settings.limits[kind]}
                    steps={rule.steps}
                    onChange={(steps) => saveRule(kind, { steps })}
                  />
                </div>
              )}
            </section>
          )
        })}
      </div>

      <h3 className="text-sm font-medium text-text mt-8 mb-1">{t('settings.timeTitle')}</h3>
      <p className="text-sm text-text-muted mb-3">{t('settings.timeBody')}</p>
      <div className="flex flex-wrap gap-4">
        <div>
          <label htmlFor={`${id}-time`} className={labelClass}>{t('settings.timeLabel')}</label>
          <input
            key={settings.remind_at}
            id={`${id}-time`}
            type="time"
            defaultValue={settings.remind_at.slice(0, 5)}
            onBlur={(e) => {
              const value = e.currentTarget.value
              if (value && value !== settings.remind_at.slice(0, 5)) save({ remind_at: `${value}:00` })
            }}
            className={`${inputClass} w-32! dark:scheme-dark`}
          />
        </div>
        <div className="min-w-0 flex-1 basis-56 max-w-xs">
          <label htmlFor={`${id}-zone`} className={labelClass}>{t('settings.zoneLabel')}</label>
          <Select<string>
            id={`${id}-zone`}
            value={settings.timezone || null}
            onChange={(timezone) => save({ timezone })}
            options={zones.map((zone) => ({ value: zone, label: zone.replaceAll('_', ' ') }))}
            placeholder={t('settings.zonePlaceholder')}
            searchable
            className="w-full"
          />
        </div>
      </div>

      {workspaces.length > 1 && (
        <>
          <h3 className="text-sm font-medium text-text mt-8 mb-1">{t('settings.workspacesTitle')}</h3>
          <p className="text-sm text-text-muted mb-3">{t('settings.workspacesBody')}</p>
          <ul className="border border-border divide-y divide-border">
            {workspaces.map((ws) => {
              const muted = settings.muted_workspace_ids.includes(ws.id)
              return (
                <li key={ws.id} className="flex items-center justify-between gap-3 px-4 py-2 min-h-[44px]">
                  <span className="min-w-0 truncate text-sm text-text">{ws.name}</span>
                  <Switch
                    checked={!muted}
                    onChange={(on) =>
                      save({
                        muted_workspace_ids: on
                          ? settings.muted_workspace_ids.filter((wsId) => wsId !== ws.id)
                          : [...settings.muted_workspace_ids, ws.id],
                      })
                    }
                    aria-label={t('settings.workspaceAria', { name: ws.name })}
                  />
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}
