import { useRef } from 'react'
import type { KeyboardEvent, ReactNode, RefObject } from 'react'
import {
  Baby,
  Ban,
  Banknote,
  Bookmark,
  Bus,
  Calendar,
  Car,
  Coffee,
  Coins,
  CreditCard,
  Dumbbell,
  Film,
  Fuel,
  Gamepad2,
  Gift,
  HeartPulse,
  Home,
  Landmark,
  Music,
  PiggyBank,
  Pill,
  Plane,
  Shirt,
  ShoppingBag,
  ShoppingCart,
  Smartphone,
  Star,
  Tag,
  TrainFront,
  Utensils,
  Wallet,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { bookmarkColorVar } from '../bookmarks/bookmarkMeta'
import { controlHeightClass, labelClass } from './formStyles'
// Shared appearance registry, imported cross-tree: the ONLY source of the
// icon and color key lists (the backend validates every stored value against
// it), so the lists are never re-declared in TypeScript.
import appearanceRegistry from '../../../../backend/common/appearance.json'

/** The shared appearance registry: 30 icon keys and the 10 bookmark palette
 *  color keys. Accounts, budgets, categories and workspaces store keys from
 *  these lists, never hex values or free-form names. */
export const APPEARANCE = appearanceRegistry

/** Lucide component per registry icon key. The annotation is the registry's
 *  widened key type (the JSON import infers string[], never literal unions),
 *  so string lookups type-check; the DEV guard below catches the drift a
 *  Record annotation cannot see (a registry key with no component here) at
 *  load time. */
const ICON_COMPONENTS: Record<string, LucideIcon> = {
  bookmark: Bookmark,
  wallet: Wallet,
  'piggy-bank': PiggyBank,
  landmark: Landmark,
  'credit-card': CreditCard,
  banknote: Banknote,
  coin: Coins,
  home: Home,
  cart: ShoppingCart,
  'shopping-bag': ShoppingBag,
  utensils: Utensils,
  coffee: Coffee,
  gift: Gift,
  plane: Plane,
  car: Car,
  bus: Bus,
  fuel: Fuel,
  'train-front': TrainFront,
  'heart-pulse': HeartPulse,
  pill: Pill,
  baby: Baby,
  dumbbell: Dumbbell,
  film: Film,
  music: Music,
  'gamepad-2': Gamepad2,
  smartphone: Smartphone,
  shirt: Shirt,
  star: Star,
  tag: Tag,
  calendar: Calendar,
}

if (import.meta.env.DEV) {
  for (const key of APPEARANCE.icons) {
    if (!(key in ICON_COMPONENTS)) {
      throw new Error(`No Lucide component for appearance icon key "${key}"`)
    }
  }
}

/** The None cell's key in the roving lists: the empty string never collides
 *  with a registry key, and radioGroupKeyDown maps a null value to '' for
 *  its index lookup, so a null stored value resolves to the None cell at
 *  index 0 without any change to radioGroupKeyDown itself. */
const NONE_KEY = ''

/** Roving key lists for the picker's two radiogroups: the leading None cell
 *  (sentinel at index 0) followed by the registry's keys. */
const ICON_KEYS = [NONE_KEY, ...APPEARANCE.icons]
const COLOR_KEYS = [NONE_KEY, ...APPEARANCE.colors]

/** The icon/color pair every customizable record stores. */
interface GlyphRecord {
  icon: string | null
  color: string | null
}

/** A record's lucide glyph in its palette color - the record counterpart of
 *  BookmarkGlyph over the shared registry. An unknown or null icon falls back
 *  to the bookmark glyph, an unknown or null color to muted text, so a stale
 *  stored key still renders a visible glyph. Option builders use recordGlyph
 *  instead: it renders nothing when the record has no icon, so each surface
 *  keeps its own fallback (the account type icon, the budget pie). */
export function RecordGlyph({ icon, color, size, className }: {
  icon: string | null
  color: string | null
  size: number
  /** Appended AFTER the baked shrink-0 default - component defaults
      live inside the component; the passthrough covers surface-specific
      additions without forking the shape. */
  className?: string
}) {
  // Direct map lookup, not a resolver-helper call: react-hooks/static-components
  // cannot see that the call only RETURNS an existing module-scope component, so
  // it reads as a component created during render (the BookmarkGlyph lookup is
  // the sanctioned member-expression shape).
  const Icon = (icon !== null && ICON_COMPONENTS[icon]) || Bookmark
  return (
    <Icon
      size={size}
      className={`shrink-0${className ? ` ${className}` : ''}`}
      style={{ color: bookmarkColorVar(color) }}
    />
  )
}

/** The `leading` node for a picker option row, or undefined when the record
 *  has no icon - the name never hides behind a glyph it does not have. */
export function recordGlyph(record: GlyphRecord): ReactNode {
  if (record.icon === null) return undefined
  return <RecordGlyph icon={record.icon} color={record.color} size={14} />
}

/**
 * Roving radiogroup navigation (WAI-ARIA radio pattern, simplified to the
 * currency-strip idiom in BudgetDetailPage): arrows select the next/previous
 * cell AND move focus to it (wrapping), Home/End jump to the ends. The
 * keydown lives on the radiogroup container; the cells are plain buttons
 * whose native click, Enter and Space keep working. Focus and selection
 * never diverge - the arrows set both, and the only other selection path is
 * a cell's own click (which focuses that cell natively) - so deriving the
 * index from the selected value is correct whenever the value matches a
 * key. A value matching no key (an unknown stored key) has no index to
 * derive; the group's tab stop rests on the focused cell by design then, so
 * roving starts from that cell (from the first cell when nothing is
 * focused) and the first arrow press moves off it instead of re-selecting
 * it. IconColorPicker's lists carry the None sentinel at the head, so a null
 * value resolves to that first cell instead.
 */
export function radioGroupKeyDown(
  e: KeyboardEvent<HTMLDivElement>,
  keys: readonly string[],
  value: string | null,
  onSelect: (key: string) => void,
  cellRefs: RefObject<(HTMLButtonElement | null)[]>,
): void {
  const len = keys.length
  const idx = keys.indexOf(value ?? '')
  // An unknown value has no index of its own; the group's tab stop is the
  // focused cell then, so rove from where focus actually sits (first cell
  // when nothing is focused). Starting from -1 instead would make the
  // first ArrowRight re-select the cell focus already sits on.
  const base = idx === -1
    ? Math.max(0, cellRefs.current.findIndex((cell) => cell === document.activeElement))
    : idx
  let next: number
  if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = len - 1
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = base <= 0 ? len - 1 : base - 1
  else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (base + 1) % len
  else return
  e.preventDefault()
  onSelect(keys[next])
  cellRefs.current[next]?.focus()
}

const iconCellClass =
  'rounded-none flex items-center justify-center border transition-colors ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus '
const swatchCellClass =
  'h-8 w-8 rounded-none flex items-center justify-center border bg-surface hover:bg-surface-hover ' +
  'transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ' +
  'pointer-coarse:h-[44px] pointer-coarse:w-[44px] '
const selectedCellClass = 'border-primary ring-1 ring-primary'
const idleCellClass = 'border-border'
const disabledCellClass = ' opacity-50 cursor-not-allowed'

interface IconColorPickerProps {
  /** Stored icon key, or null when the record has none yet. */
  icon: string | null
  /** Stored palette color key, or null for the muted fallback color. */
  color: string | null
  /** The record's name, shown beside the preview glyph - the name always
   *  stays visible next to the icon it will wear. */
  name: string
  /** Called with the full next pair; the picker merges the untouched half. */
  onChange: (next: { icon: string | null; color: string | null }) => void
  disabled?: boolean
}

/**
 * Shared icon + color picker for the customizable records (accounts,
 * budgets, categories, workspaces). An icon radiogroup over the registry's
 * 30 keys (6 columns on phones, fixed 44px cells above), a swatch radiogroup over the 10
 * palette keys, and a live preview line. Each group leads with a None cell
 * (the Ban glyph) that clears that half, so a record can go back to no
 * icon or no color; the None cell also holds the group's tab stop whenever
 * the stored value matches no cell - its own null selection, or an unknown
 * key from a hand-edited import - so the radiogroup always has exactly one
 * tab stop. Icon and color cell names resolve through the bookmarks
 * catalog (the palette's aria names live there); the key itself is the
 * fallback so an untranslated key still announces.
 */
export default function IconColorPicker({ icon, color, name, onChange, disabled = false }: IconColorPickerProps) {
  const { t } = useTranslation('bookmarks')
  const iconCellRefs = useRef<(HTMLButtonElement | null)[]>([])
  const colorCellRefs = useRef<(HTMLButtonElement | null)[]>([])

  // A stored key that matches a registry cell owns the group's single tab
  // stop; anything else (null or unknown) hands it to the None cell.
  const hasKnownIcon = icon !== null && APPEARANCE.icons.includes(icon)
  const hasKnownColor = color !== null && APPEARANCE.colors.includes(color)

  const iconLabel = (key: string) => t(`icons.${key}`, { defaultValue: key })
  const colorLabel = (key: string) => t(`colors.${key}`, { defaultValue: key })

  return (
    <div className="space-y-3">
      <div>
        <label className={labelClass}>{t('iconLabel')}</label>
        <div
          role="radiogroup"
          aria-label={t('iconLabel')}
          onKeyDown={(e) => radioGroupKeyDown(e, ICON_KEYS, icon, (key) => onChange({ icon: key === NONE_KEY ? null : key, color }), iconCellRefs)}
          className="grid grid-cols-6 sm:grid-cols-[repeat(auto-fill,2.75rem)] gap-1"
        >
          {/* The None cell: roving index 0, clears the icon. It keeps the
              group's tab stop whenever no registry cell is selected (a
              null pick, or an unknown stored key). */}
          <button
            ref={(el) => { iconCellRefs.current[0] = el }}
            type="button"
            role="radio"
            aria-checked={icon === null}
            tabIndex={hasKnownIcon ? -1 : 0}
            aria-label={t('noneLabel')}
            disabled={disabled}
            onClick={() => onChange({ icon: null, color })}
            className={
              iconCellClass +
              controlHeightClass +
              (icon === null ? ` ${selectedCellClass} text-text bg-surface-hover` : ` ${idleCellClass} text-text-muted hover:text-text hover:bg-surface-hover`) +
              (disabled ? disabledCellClass : '')
            }
          >
            <Ban size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
          {APPEARANCE.icons.map((key, i) => {
            // Inline member-expression lookup (a call-assigned capitalized
            // identifier reads as a component created during render to the
            // react-hooks lint; indexing the map is the sanctioned shape).
            const CellIcon = ICON_COMPONENTS[key] || Bookmark
            const isSelected = key === icon
            return (
              <button
                key={key}
                ref={(el) => { iconCellRefs.current[i + 1] = el }}
                type="button"
                role="radio"
                aria-checked={isSelected}
                tabIndex={isSelected ? 0 : -1}
                aria-label={iconLabel(key)}
                disabled={disabled}
                onClick={() => onChange({ icon: key, color })}
                className={
                  iconCellClass +
                  controlHeightClass +
                  (isSelected ? ` ${selectedCellClass} text-text bg-surface-hover` : ` ${idleCellClass} text-text-muted hover:text-text hover:bg-surface-hover`) +
                  (disabled ? disabledCellClass : '')
                }
              >
                <CellIcon size={14} />
              </button>
            )
          })}
        </div>
      </div>

      <div>
        <label className={labelClass}>{t('colorLabel')}</label>
        <div
          role="radiogroup"
          aria-label={t('colorLabel')}
          onKeyDown={(e) => radioGroupKeyDown(e, COLOR_KEYS, color, (key) => onChange({ icon, color: key === NONE_KEY ? null : key }), colorCellRefs)}
          className="flex flex-wrap gap-2"
        >
          {/* The color group's None cell, same shape as the icon group's:
              roving index 0, clears the color, keeps the tab stop whenever
              no swatch matches the stored value. */}
          <button
            ref={(el) => { colorCellRefs.current[0] = el }}
            type="button"
            role="radio"
            aria-checked={color === null}
            tabIndex={hasKnownColor ? -1 : 0}
            aria-label={t('noneLabel')}
            disabled={disabled}
            onClick={() => onChange({ icon, color: null })}
            className={
              swatchCellClass +
              (color === null ? selectedCellClass : idleCellClass) +
              (disabled ? disabledCellClass : '')
            }
          >
            <Ban size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
          {APPEARANCE.colors.map((key, i) => {
            const isSelected = key === color
            return (
              <button
                key={key}
                ref={(el) => { colorCellRefs.current[i + 1] = el }}
                type="button"
                role="radio"
                aria-checked={isSelected}
                tabIndex={isSelected ? 0 : -1}
                aria-label={colorLabel(key)}
                disabled={disabled}
                onClick={() => onChange({ icon, color: key })}
                className={
                  swatchCellClass +
                  (isSelected ? selectedCellClass : idleCellClass) +
                  (disabled ? disabledCellClass : '')
                }
              >
                {/* Palette CSS variables (user-chosen color data, not theme
                    tokens), shared with the bookmark swatches. */}
                <span className="h-5 w-5 rounded-none" style={{ backgroundColor: bookmarkColorVar(key) }} />
              </button>
            )
          })}
        </div>
      </div>

      {/* Live preview: the record's glyph in the chosen palette color beside
          its name (a record with no icon yet shows the bookmark fallback). */}
      <div className="flex items-center gap-2">
        <RecordGlyph icon={icon} color={color} size={14} />
        <span className="text-xs text-text truncate">{name || '\u00A0'}</span>
      </div>
    </div>
  )
}
