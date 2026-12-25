import { useState } from 'react'
import { ChartColumn, Settings2, Table2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { controlHeightClass, iconButtonClass } from '../common/formStyles'
import ChartSettingsMenu, { type ChartSettingsGroup } from './ChartSettingsMenu'
import type { ChartSettingsChange } from '../../types'

/* The two chart series tokens (see index.css): slot 1 for the first series,
   slot 2 for the second. Every chart draws its series from these two slots
   only, and text never wears series color. */
export const SERIES_1 = 'var(--chart-series-1)'
export const SERIES_2 = 'var(--chart-series-2)'

/** One toggleable series: the key the chart's marks hide by, plus the label
 *  and swatch color shown in the legend. */
export interface ChartSeries {
  key: string
  label: string
  color: string
}

/** The series keys a card's legend has switched off. The paired charts draw
 *  the keys 'planned' and 'actual'; a legend for them carries the same
 *  keys. */
export type HiddenSeries = ReadonlySet<string>

function Legend({ items, hidden, onToggle }: { items: ChartSeries[]; hidden: HiddenSeries; onToggle: (key: string) => void }) {
  const visibleCount = items.filter((s) => !hidden.has(s.key)).length
  return (
    <div className="flex flex-wrap items-center gap-x-1 gap-y-0">
      {items.map((s) => {
        const off = hidden.has(s.key)
        return (
          <button
            key={s.key}
            type="button"
            onClick={() => onToggle(s.key)}
            aria-pressed={!off}
            disabled={visibleCount === 1 && !off}
            className={`flex items-center gap-1.5 rounded-sm px-1.5 text-[10px] capitalize text-text-muted transition-colors hover:bg-surface-hover hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus disabled:cursor-not-allowed ${controlHeightClass} ${off ? 'opacity-50' : ''}`}
          >
            <span className="inline-block h-2.5 w-2.5 rounded-[2px]" style={{ background: s.color }} aria-hidden="true" />
            {s.label}
          </button>
        )
      })}
    </div>
  )
}

/** A label that fills the rest of its row in the muted tone, in place of
 *  the row's value cells: a month without a period has no figures. */
export interface SpanningLabel {
  text: string
  colSpan: number
}

export type TableCell = string | number | SpanningLabel

export function DataTable({ head, rows }: { head: string[]; rows: TableCell[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-[9px] font-mono uppercase tracking-widest text-text-muted border-b border-border">
            {head.map((h, i) => (
              <th key={h} className={`py-1.5 px-2 ${i === 0 ? 'text-left' : 'text-right'}`}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((cell, ci) =>
                typeof cell === 'object' ? (
                  <td key={ci} colSpan={cell.colSpan} className="py-1.5 px-2 text-left text-text-muted">
                    {cell.text}
                  </td>
                ) : (
                  <td key={ci} className={`py-1.5 px-2 ${ci === 0 ? 'text-left text-text' : 'text-right font-mono tabular-nums text-text-muted'}`}>{cell}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** The persisted chart-or-table choice: the stored value seeds the
 *  toggle when the settings blob arrives, and every toggle saves through
 *  it - the choice survives a reload and follows the person to another
 *  device. Omit for a card whose host stores no chart settings. */
export interface ChartCardView {
  stored: 'chart' | 'table' | null
  onSave: (view: 'chart' | 'table') => void
}

interface ChartCardProps {
  title: string
  /** The card's toggleable series and its legend row. Omit for a chart
   *  with a single series - a lone toggle has nothing to switch back to. */
  legend?: ChartSeries[]
  table: React.ReactNode
  /** Opens the host's own sheet from the gear; omit while the host has
   *  no sheet and the button stays out of the header. */
  onOpenSettings?: () => void
  /** The chart's settings menu: the option groups the widget declares
   *  and the write-back. Passing it renders the gear and hosts the menu
   *  (an anchored panel on desktop, a sheet on phones); a choice applies
   *  at once and the menu stays open. It replaces the bare
   *  onOpenSettings gear when both are passed. */
  settings?: {
    groups: ChartSettingsGroup[]
    onChange: (change: ChartSettingsChange) => void
  }
  /** The persisted chart-or-table choice. Absent while the host's
   *  settings blob is still loading. */
  view?: ChartCardView
  children: (hidden: HiddenSeries) => React.ReactNode
}

export default function ChartCard({ title, legend, table, onOpenSettings, settings, view, children }: ChartCardProps) {
  const { t } = useTranslation('numbers')
  const [showTable, setShowTable] = useState(false)
  const [hidden, setHidden] = useState<HiddenSeries>(new Set())
  // The stored view seeds the toggle once it arrives (a cold cache
  // mounts the card before the settings blob lands) and on every stored
  // value change; the identity compare leaves a local toggle alone when
  // a refetch returns the same value. Loop-safe by construction: the
  // latch write disproves its own guard on the immediate re-render.
  const [seededView, setSeededView] = useState<'chart' | 'table' | null>(null)
  if (view != null && seededView !== view.stored) {
    setSeededView(view.stored)
    setShowTable(view.stored === 'table')
  }
  const toggleSeries = (key: string) => {
    setHidden((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  // The toggle persists when the host stores chart settings: the local
  // flip renders at once, the save follows it (optimistic on the same
  // blob, rolled back with a toast by the host's handler on failure).
  const toggleView = () => {
    const next = !showTable
    setShowTable(next)
    view?.onSave(next ? 'table' : 'chart')
  }
  const toggleLabel = showTable ? t('charts.showChart') : t('charts.showTable')
  return (
    <div className="border border-border rounded-sm bg-surface p-4">
      {/* The title never shrinks to make room beside the controls: a long
          title (uk) wrapped to several lines squeezed against the legend
          sitting vertically centered next to it. shrink-0 keeps the title
          at its own width and the control row wraps UNDER it instead;
          max-w-full lets a title wider than the card still wrap within
          its own line, never overflowing it. */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0 mb-3">
        <h3 className="shrink-0 max-w-full text-sm font-medium text-text">{title}</h3>
        <div className="flex items-center gap-1">
          {legend && <Legend items={legend} hidden={hidden} onToggle={toggleSeries} />}
          {settings ? (
            <ChartSettingsMenu
              label={t('charts.settings')}
              title={title}
              groups={settings.groups}
              onChange={settings.onChange}
            />
          ) : (
            onOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                aria-label={t('charts.settings')}
                title={t('charts.settings')}
                className={iconButtonClass}
              >
                <Settings2 size={13} strokeWidth={1.5} aria-hidden="true" />
              </button>
            )
          )}
          <button
            type="button"
            onClick={toggleView}
            aria-label={toggleLabel}
            title={toggleLabel}
            className={iconButtonClass}
          >
            {showTable ? (
              <ChartColumn size={13} strokeWidth={1.5} aria-hidden="true" />
            ) : (
              <Table2 size={13} strokeWidth={1.5} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
      {showTable ? table : children(hidden)}
    </div>
  )
}
