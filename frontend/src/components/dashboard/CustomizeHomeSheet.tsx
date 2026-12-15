// Customize Home sheet: one row per Dashboard section of the effective
// layout, each with a move-up/move-down chevron pair, a visibility
// Switch, and (from md up, where the two-column grid is live) a half or
// full width choice. Below the list, "Restore default Home" puts back
// the default set and clears the chart settings after a confirmation.
// Mount-per-use - the caller's conditional render is the open
// mechanism, so this component owns its Modal with open hardcoded and no
// open prop of its own. Layout is personal member settings (every role
// manages its own row), stored on the home facet: every change PATCHes the
// COMPLETE section list (the facet is a full replace) through
// useUpdateWorkspaceSettings, whose success refetch feeds the Dashboard
// behind the sheet; a failed save toasts the server's message and the row
// falls back to the stored value.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import toast from 'react-hot-toast'
import { ChevronDown, ChevronUp } from 'lucide-react'
import Modal from '../common/Modal'
import ConfirmDialog from '../common/ConfirmDialog'
import SegmentedControl from '../common/SegmentedControl'
import Switch from '../common/Switch'
import { secondaryButtonClass } from '../common/formStyles'
import {
  homePatchWithCharts,
  normalizeChartEntry,
  useUpdateWorkspaceSettings,
  useWorkspaceSettings,
} from '../../hooks/useWorkspaceSettings'
import { normalizeHomeLayout } from '../../utils/pageDefaults'
import { getApiErrorMessage } from '../../utils/errors'
import type { HomeSection, HomeSectionKey } from '../../types'

// Section display names reuse the widget titles - the same words the
// Dashboard itself renders for each section.
const SECTION_LABEL_KEYS = {
  accounts: 'balances.title',
  budget: 'budget.title',
  upcoming: 'upcoming.title',
  recent: 'recent.title',
  cashflow: 'cashflow.title',
  'balance-trend': 'balanceTrend.title',
  category: 'category.title',
  pinned: 'pinned.title',
} as const

// One sentence on what a widget shows, beside its row, for the widgets
// that ship off by default: their row would otherwise list a name for
// something the reader has never seen. The default-on widgets need no
// introduction, so they carry no entry.
const SECTION_DESCRIPTION_KEYS = {
  'balance-trend': 'balanceTrend.description',
  category: 'category.description',
  pinned: 'pinned.description',
} as const

// Adjacent icon buttons: pointer-coarse 44px floors with a negative vertical
// margin so the row height stays put while the neighbors stay flush. NOT
// .touch-hit - its expanded absolute hit area would overlap the neighboring
// chevron button. Same idiom as the bookmark rows' move pair.
const chevronButtonClass =
  'flex items-center justify-center p-1.5 rounded-none pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] pointer-coarse:-my-2 ' +
  'text-text-muted hover:text-text hover:bg-surface-hover transition-colors disabled:opacity-30 disabled:cursor-not-allowed ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus'

// The built-in width - the stored null and anything unrecognised read
// as it.
const DEFAULT_WIDTH = 'half' as const

interface CustomizeHomeSheetProps {
  onClose: () => void
}

export default function CustomizeHomeSheet({ onClose }: CustomizeHomeSheetProps) {
  const { t } = useTranslation('dashboard')
  const { data: settings } = useWorkspaceSettings()
  const update = useUpdateWorkspaceSettings()
  // The effective layout, seeded from the same server truth the Dashboard
  // renders. The draft holds the user's changes until the refetch confirms
  // them; while it is null a late-arriving stored layout (a cold cache) still
  // reaches the sheet instead of being overwritten by a stale seed.
  const [draft, setDraft] = useState<HomeSection[] | null>(null)
  const [resetOpen, setResetOpen] = useState(false)
  const sections = draft ?? normalizeHomeLayout(settings?.home?.sections)
  const widthOptions = [
    { value: 'half' as const, label: t('chartSettings.widthHalf') },
    { value: 'full' as const, label: t('chartSettings.widthFull') },
  ]

  const save = (next: HomeSection[]) => {
    const previous = sections
    setDraft(next)
    // The home facet is replaced whole on every PATCH: the stored chart
    // settings and pins echo verbatim - an omitted sub-facet would reset
    // to null and silently wipe them.
    update
      .mutateAsync({
        home: {
          sections: next,
          charts: settings?.home?.charts ?? null,
          pinned_category_ids: settings?.home?.pinned_category_ids ?? null,
        },
      })
      .catch((error) => {
        toast.error(getApiErrorMessage(error, t('customize.saveFailed')))
        setDraft(previous)
      })
  }

  // The row's half/full width choice, stored on the home facet's charts
  // map like every chart setting (any widget key can carry a width). The
  // built-in half stores null; the entry merges over the stored one,
  // never replaces it (a charts entry is also a whole-replace).
  const saveWidth = (key: HomeSectionKey, width: 'half' | 'full') => {
    if (settings == null) return
    update
      .mutateAsync({ home: homePatchWithCharts(settings, key, { width: width === 'half' ? null : width }).home })
      .catch((error) => {
        toast.error(getApiErrorMessage(error, t('chartSettings.saveFailed')))
      })
  }

  // Restore default Home: the default widget set comes back and the
  // chart settings clear; the pins stay (they are their own facet, not
  // part of the default set). The draft clears on success so the rows
  // show the restored set at once, ahead of the refetch.
  const restoreDefaults = () => {
    update
      .mutateAsync({
        home: {
          sections: normalizeHomeLayout(null),
          charts: null,
          pinned_category_ids: settings?.home?.pinned_category_ids ?? null,
        },
      })
      .then(() => {
        setResetOpen(false)
        setDraft(null)
      })
      .catch((error) => {
        toast.error(getApiErrorMessage(error, t('customize.saveFailed')))
      })
  }

  const setVisible = (key: HomeSectionKey, visible: boolean) => {
    save(sections.map((section) => (section.key === key ? { ...section, visible } : section)))
  }

  const move = (index: number, direction: 'up' | 'down') => {
    const target = direction === 'up' ? index - 1 : index + 1
    if (target < 0 || target >= sections.length) return
    const next = [...sections]
    ;[next[index], next[target]] = [next[target], next[index]]
    save(next)
  }

  return (
    <>
      <Modal open onClose={onClose} size="md" className="p-4" title={t('customize.title')}>
        <div className="divide-y divide-border">
          {sections.map((section, index) => {
            const label = t(SECTION_LABEL_KEYS[section.key])
            const descriptionKey =
              section.key in SECTION_DESCRIPTION_KEYS
                ? SECTION_DESCRIPTION_KEYS[section.key as keyof typeof SECTION_DESCRIPTION_KEYS]
                : undefined
            const width = normalizeChartEntry(settings?.home?.charts?.[section.key]).width ?? DEFAULT_WIDTH
            return (
              <div key={section.key} className="flex items-center gap-3 py-3 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="truncate">{label}</div>
                  {descriptionKey !== undefined && (
                    <div className="text-xs text-text-muted">{t(descriptionKey)}</div>
                  )}
                </div>
                {/* Every control pauses on the same gate (a pending save, or
                    the stored facet not yet loaded): the facet PATCH replaces
                    the whole layout, so a control firing in either window
                    would race another in-flight write or echo the default
                    layout over the stored one. */}
                <div className="flex items-center gap-1 shrink-0">
                  {/* The width choice is meaningless below md, where the
                      grid is one column - hidden there, not unmounted, so
                      the row keeps one stable tree. */}
                  <div className="max-md:hidden w-32">
                    <SegmentedControl
                      value={width}
                      onChange={(next) => saveWidth(section.key, next)}
                      options={widthOptions}
                      aria-label={t('customize.widthAria', { name: label })}
                      disabled={update.isPending || settings == null}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => move(index, 'up')}
                    disabled={index === 0 || update.isPending || settings == null}
                    title={t('customize.moveUpAria', { name: label })}
                    aria-label={t('customize.moveUpAria', { name: label })}
                    className={chevronButtonClass}
                  >
                    <ChevronUp size={14} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => move(index, 'down')}
                    disabled={index === sections.length - 1 || update.isPending || settings == null}
                    title={t('customize.moveDownAria', { name: label })}
                    aria-label={t('customize.moveDownAria', { name: label })}
                    className={chevronButtonClass}
                  >
                    <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                  <Switch
                    checked={section.visible}
                    onChange={(checked) => setVisible(section.key, checked)}
                    aria-label={t('customize.showAria', { name: label })}
                    disabled={update.isPending || settings == null}
                  />
                </div>
              </div>
            )
          })}
        </div>
        <div className="pt-3">
          <button
            type="button"
            onClick={() => setResetOpen(true)}
            disabled={update.isPending || settings == null}
            className={secondaryButtonClass + ' w-full'}
          >
            {t('customize.restore')}
          </button>
        </div>
      </Modal>
      {/* The confirm chains on top of the sheet: rendered after it, so
          DOM order decides stacking at the shared z-modal level and the
          later-mounted panel closes first on Escape. */}
      {resetOpen && (
        <ConfirmDialog
          isOpen
          title={t('customize.restoreTitle')}
          message={t('customize.restoreMessage')}
          confirmLabel={t('customize.restoreConfirm')}
          destructive={false}
          isPending={update.isPending}
          onConfirm={restoreDefaults}
          onCancel={() => setResetOpen(false)}
        />
      )}
    </>
  )
}
