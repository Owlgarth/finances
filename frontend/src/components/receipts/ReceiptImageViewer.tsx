import { useEffect, useId, useRef } from 'react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  SyntheticEvent as ReactSyntheticEvent,
} from 'react'
import { Maximize, RotateCw, X, ZoomIn, ZoomOut } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useOverlay } from '../../hooks/useOverlay'
import { iconButtonClass } from '../common/formStyles'

/** One value the scanner read from a receipt photo, with its translated field label. */
export interface ReceiptReadValue {
  label: string
  value: string
}

interface Props {
  /** Object URL of the receipt's bytes. The parent created it and revokes it. */
  src: string
  /** Values the scanner read. They become the photo's text alternative. */
  readValues?: ReadonlyArray<ReceiptReadValue>
  /**
   * Given only for the full-screen form: the viewer is then a modal overlay
   * and this closes it. Without it the viewer sits in the flow of the page.
   */
  onClose?: () => void
  /** Extra classes of the in-flow form. The overlay fills the viewport and takes none. */
  className?: string
}

interface Point {
  x: number
  y: number
}

/** How the photo is placed in the viewport. */
interface View {
  /** CSS pixels per image pixel. */
  scale: number
  /** Where the photo's centre sits, relative to the viewport centre. */
  x: number
  y: number
  /** Quarter turns clockwise, 0 to 3. */
  turn: number
}

/** The sizes a view is computed from. */
interface Geometry {
  viewport: Point
  /** The viewport's box on the page, for turning client coordinates into anchors. */
  rect: DOMRect
  image: Point
  /** The scale at which the whole photo is visible at the view's turn. */
  fit: number
}

/** One pointer that is on the photo right now. */
interface ActivePointer extends Point {
  id: number
}

/**
 * The gesture in progress: one pointer pans, two pinch. Positions are
 * measured against what they were when the gesture began.
 */
interface Gesture {
  pointers: ActivePointer[]
  /** The view when the gesture began. */
  start: View
  geometry: Geometry
  /** Where the first pointer went down. */
  origin: Point
  /** The two pointers' distance when the second one went down; never zero. */
  pinchDistance: number
  /** Their midpoint then, relative to the viewport centre. */
  pinchAnchor: Point
  /** True once a single pointer moved past the slop, so no tap comes of it. */
  moved: boolean
  /** True when this press is the second of a double tap. */
  double: boolean
}

/** One zoom step: the buttons and keys multiply the scale by this. */
const ZOOM_STEP = 1.5
/** Farthest in: four times the larger of fit and full size. */
const MAX_ZOOM = 4
/** How far one arrow key moves the photo, in CSS pixels. */
const KEY_PAN_PX = 60
/** Wheel sensitivity: one notch of 100 scales the photo by about 1.22. */
const WHEEL_SENSITIVITY = 0.002
const DOUBLE_TAP_MS = 300
const DOUBLE_TAP_DISTANCE_PX = 32
const PAN_SLOP_PX = 8

/** The photo's width and height after its quarter turns. */
function turnedSize(image: Point, turn: number): Point {
  return turn % 2 === 1 ? { x: image.y, y: image.x } : { x: image.x, y: image.y }
}

/** The largest scale at which the whole photo is inside the viewport. */
function fitScale(viewport: Point, image: Point, turn: number): number {
  const size = turnedSize(image, turn)
  if (!viewport.x || !viewport.y || !size.x || !size.y) return 1
  return Math.min(viewport.x / size.x, viewport.y / size.y)
}

/**
 * Fit and full size are both always reachable: the range runs from the
 * smaller of the two to four times the larger.
 */
function clampScale(scale: number, fit: number): number {
  return Math.min(Math.max(fit, 1) * MAX_ZOOM, Math.max(Math.min(fit, 1), scale))
}

/** Keeps the photo covering the viewport, and centred on an axis it does not fill. */
function clampOffset(view: View, geometry: Geometry): View {
  const size = turnedSize(geometry.image, view.turn)
  const maxX = Math.max(0, (size.x * view.scale - geometry.viewport.x) / 2)
  const maxY = Math.max(0, (size.y * view.scale - geometry.viewport.y) / 2)
  return {
    ...view,
    x: Math.min(maxX, Math.max(-maxX, view.x)),
    y: Math.min(maxY, Math.max(-maxY, view.y)),
  }
}

/**
 * Scales the photo about a point of the viewport (given relative to the
 * viewport centre), so the detail under that point stays under it.
 */
function zoomAbout(view: View, scale: number, anchor: Point, geometry: Geometry): View {
  const next = clampScale(scale, geometry.fit)
  const ratio = next / view.scale
  return clampOffset(
    {
      ...view,
      scale: next,
      x: anchor.x - ratio * (anchor.x - view.x),
      y: anchor.y - ratio * (anchor.y - view.y),
    },
    geometry,
  )
}

/** A point on the page, re-expressed relative to the viewport centre. */
function anchorOf(rect: DOMRect, point: Point): Point {
  return { x: point.x - (rect.left + rect.width / 2), y: point.y - (rect.top + rect.height / 2) }
}

/** The sizes the view is computed from; null until the photo has loaded. */
function readGeometry(
  surface: HTMLDivElement | null,
  image: HTMLImageElement | null,
  turn: number,
): Geometry | null {
  if (!surface || !image || !image.naturalWidth || !image.naturalHeight) return null
  const rect = surface.getBoundingClientRect()
  const viewport = { x: rect.width, y: rect.height }
  const size = { x: image.naturalWidth, y: image.naturalHeight }
  return { viewport, rect, image: size, fit: fitScale(viewport, size, turn) }
}

/** Writes the view to the photo. Offsets are rounded so a hairline of drift never shows. */
function draw(image: HTMLImageElement | null, view: View) {
  if (!image) return
  const px = (value: number) => Math.round(value * 1000) / 1000
  image.style.transform = `translate(${px(view.x)}px, ${px(view.y)}px) rotate(${view.turn * 90}deg) scale(${view.scale})`
}

/**
 * A receipt photo in full, with zoom, pan and rotate by gesture, button and
 * keyboard. Every gesture has a button: zoom in, zoom out, rotate and fit.
 *
 * The view lives in a ref and is written to the photo's transform directly,
 * so a pinch or a drag never re-renders; handlers are fresh every render and
 * read what the previous event left in the refs.
 *
 * The overlay form is the sanctioned lightbox exception to the Modal rule:
 * its content is the viewport, so it goes through useOverlay (stack-aware
 * Escape, scroll lock, focus capture and restore) with a dialog panel of its
 * own. The in-flow form is page content and joins no overlay stack.
 */
export default function ReceiptImageViewer({ src, readValues, onClose, className }: Props) {
  const { t } = useTranslation('transactions')
  const panelRef = useOverlay(onClose !== undefined, () => onClose?.())
  const surfaceRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const viewRef = useRef<View>({ scale: 1, x: 0, y: 0, turn: 0 })
  // The fit scale as last measured. It is what tells a resize or a turn
  // whether the photo was being shown whole.
  const fitRef = useRef(1)
  const gestureRef = useRef<Gesture | null>(null)
  const lastTapRef = useRef<{ point: Point; at: number } | null>(null)
  const valuesId = useId()
  const values = readValues ?? []

  // The wheel zooms. A native listener, because React registers wheel as
  // passive and the page must not scroll underneath while it zooms the photo.
  useEffect(() => {
    const surface = surfaceRef.current
    if (!surface) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const geometry = readGeometry(surface, imageRef.current, viewRef.current.turn)
      if (!geometry) return
      // Firefox reports lines or pages where others report pixels.
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1
      const factor = Math.exp(-event.deltaY * unit * WHEEL_SENSITIVITY)
      const next = zoomAbout(
        viewRef.current,
        viewRef.current.scale * factor,
        anchorOf(geometry.rect, { x: event.clientX, y: event.clientY }),
        geometry,
      )
      viewRef.current = next
      draw(imageRef.current, next)
    }
    surface.addEventListener('wheel', onWheel, { passive: false })
    return () => surface.removeEventListener('wheel', onWheel)
  }, [])

  // The viewport can change size (the window, the on-screen keyboard). The
  // photo keeps its zoom where the new size allows and stays inside.
  useEffect(() => {
    const surface = surfaceRef.current
    if (!surface) return
    const observer = new ResizeObserver(() => {
      const image = imageRef.current
      const geometry = readGeometry(surface, image, viewRef.current.turn)
      if (!geometry) return
      const current = viewRef.current
      // Whole before the change, whole after it; a zoom is kept where the range allows.
      const scale =
        Math.abs(current.scale - fitRef.current) < 0.001 ? geometry.fit : clampScale(current.scale, geometry.fit)
      fitRef.current = geometry.fit
      const next = clampOffset({ ...current, scale }, geometry)
      viewRef.current = next
      draw(image, next)
    })
    observer.observe(surface)
    return () => observer.disconnect()
  }, [])

  const commit = (next: View) => {
    viewRef.current = next
    draw(imageRef.current, next)
  }

  /** The sizes as they are now. Also records the current fit scale. */
  const geometryNow = () => {
    const geometry = readGeometry(surfaceRef.current, imageRef.current, viewRef.current.turn)
    if (geometry) fitRef.current = geometry.fit
    return geometry
  }

  /** Zooms about the centre of the viewport, as the buttons and the keys do. */
  const zoomBy = (factor: number) => {
    const geometry = geometryNow()
    if (geometry) commit(zoomAbout(viewRef.current, viewRef.current.scale * factor, { x: 0, y: 0 }, geometry))
  }

  /** Shows the whole photo, keeping its turn. */
  const fitToViewport = () => {
    const geometry = geometryNow()
    if (geometry) commit({ scale: geometry.fit, x: 0, y: 0, turn: viewRef.current.turn })
  }

  const turnClockwise = () => {
    const geometry = geometryNow()
    if (!geometry) return
    const turn = (viewRef.current.turn + 1) % 4
    const fit = fitScale(geometry.viewport, geometry.image, turn)
    // Whole before the turn, whole after it; a zoom is kept where the range allows.
    const scale =
      Math.abs(viewRef.current.scale - geometry.fit) < 0.001 ? fit : clampScale(viewRef.current.scale, fit)
    fitRef.current = fit
    commit(clampOffset({ ...viewRef.current, turn, scale }, geometry))
  }

  /** Moves the photo by the offset; returns whether it moved at all. */
  const panBy = (dx: number, dy: number) => {
    const geometry = geometryNow()
    if (!geometry) return false
    const current = viewRef.current
    const next = clampOffset({ ...current, x: current.x + dx, y: current.y + dy }, geometry)
    commit(next)
    return next.x !== current.x || next.y !== current.y
  }

  /** Double tap: swaps fit and full size, zooming about the tapped point. */
  const toggleFullSize = (point: Point) => {
    const geometry = geometryNow()
    if (!geometry) return
    const current = viewRef.current
    const atFit = Math.abs(current.scale - geometry.fit) < 0.001
    commit(
      atFit
        ? zoomAbout(current, 1, anchorOf(geometry.rect, point), geometry)
        : { scale: geometry.fit, x: 0, y: 0, turn: current.turn },
    )
  }

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const geometry = geometryNow()
    if (!geometry) return
    // Capture keeps a pointer's moves coming to the photo when it leaves it.
    e.currentTarget.setPointerCapture(e.pointerId)
    const gesture = gestureRef.current
    const point = { x: e.clientX, y: e.clientY }
    if (gesture) {
      // A third pointer changes nothing.
      if (gesture.pointers.length !== 1) return
      const [first] = gesture.pointers
      gesture.pointers.push({ id: e.pointerId, ...point })
      const a = anchorOf(geometry.rect, first)
      const b = anchorOf(geometry.rect, point)
      gesture.start = viewRef.current
      gesture.geometry = geometry
      gesture.pinchDistance = Math.hypot(a.x - b.x, a.y - b.y) || 1
      gesture.pinchAnchor = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      return
    }
    const lastTap = lastTapRef.current
    gestureRef.current = {
      pointers: [{ id: e.pointerId, ...point }],
      start: viewRef.current,
      geometry,
      origin: point,
      pinchDistance: 1,
      pinchAnchor: { x: 0, y: 0 },
      moved: false,
      double:
        !!lastTap &&
        e.timeStamp - lastTap.at < DOUBLE_TAP_MS &&
        Math.hypot(point.x - lastTap.point.x, point.y - lastTap.point.y) < DOUBLE_TAP_DISTANCE_PX,
    }
  }

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current
    const pointer = gesture?.pointers.find((item) => item.id === e.pointerId)
    if (!gesture || !pointer) return
    pointer.x = e.clientX
    pointer.y = e.clientY
    if (gesture.pointers.length === 2) {
      const [a, b] = gesture.pointers
      const distance = Math.hypot(a.x - b.x, a.y - b.y) || 1
      const mid = anchorOf(gesture.geometry.rect, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
      // The detail that was under the fingers' midpoint when the pinch
      // began stays under their midpoint now.
      const scale = clampScale(gesture.start.scale * (distance / gesture.pinchDistance), gesture.geometry.fit)
      const ratio = scale / gesture.start.scale
      commit(
        clampOffset(
          {
            ...gesture.start,
            scale,
            x: mid.x - ratio * (gesture.pinchAnchor.x - gesture.start.x),
            y: mid.y - ratio * (gesture.pinchAnchor.y - gesture.start.y),
          },
          gesture.geometry,
        ),
      )
      return
    }
    if (!gesture.moved) {
      if (Math.hypot(e.clientX - gesture.origin.x, e.clientY - gesture.origin.y) < PAN_SLOP_PX) return
      gesture.moved = true
    }
    commit(
      clampOffset(
        {
          ...gesture.start,
          x: gesture.start.x + (e.clientX - gesture.origin.x),
          y: gesture.start.y + (e.clientY - gesture.origin.y),
        },
        gesture.geometry,
      ),
    )
  }

  const endPointer = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const gesture = gestureRef.current
    if (!gesture) return
    const index = gesture.pointers.findIndex((item) => item.id === e.pointerId)
    if (index === -1) return
    gesture.pointers.splice(index, 1)
    if (gesture.pointers.length === 1) {
      // One finger lifted: the other now pans from where it is.
      const [rest] = gesture.pointers
      gestureRef.current = { ...gesture, start: viewRef.current, origin: { x: rest.x, y: rest.y }, moved: true }
      return
    }
    if (gesture.pointers.length > 0) return
    gestureRef.current = null
    if (cancelled) return
    if (gesture.moved || Math.hypot(e.clientX - gesture.origin.x, e.clientY - gesture.origin.y) >= PAN_SLOP_PX) {
      lastTapRef.current = null
      return
    }
    if (gesture.double) {
      // The second tap of a pair; a third tap starts a new pair.
      lastTapRef.current = null
      toggleFullSize({ x: e.clientX, y: e.clientY })
      return
    }
    lastTapRef.current = { point: { x: e.clientX, y: e.clientY }, at: e.timeStamp }
  }

  const handleKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    // Browser shortcuts stay the browser's: Ctrl or Cmd with plus, minus or R
    // zooms or reloads the page itself.
    if (e.ctrlKey || e.metaKey || e.altKey) return
    // `code` is the physical key, so the shortcuts hold on every keyboard layout.
    switch (e.code) {
      case 'Equal':
        zoomBy(ZOOM_STEP)
        break
      case 'Minus':
        zoomBy(1 / ZOOM_STEP)
        break
      case 'ArrowLeft':
        // Arrows scroll the view, as they do on a page.
        if (!panBy(KEY_PAN_PX, 0)) return
        break
      case 'ArrowRight':
        if (!panBy(-KEY_PAN_PX, 0)) return
        break
      case 'ArrowUp':
        if (!panBy(0, KEY_PAN_PX)) return
        break
      case 'ArrowDown':
        if (!panBy(0, -KEY_PAN_PX)) return
        break
      case 'KeyR':
        turnClockwise()
        break
      default:
        return
    }
    e.preventDefault()
  }

  const handleLoad = (e: ReactSyntheticEvent<HTMLImageElement>) => {
    // A photo starts upright and whole, however the last one was left.
    gestureRef.current = null
    lastTapRef.current = null
    const image = e.currentTarget
    const geometry = readGeometry(surfaceRef.current, image, 0)
    fitRef.current = geometry?.fit ?? 1
    viewRef.current = { scale: fitRef.current, x: 0, y: 0, turn: 0 }
    draw(image, viewRef.current)
    // Hidden until here, so the photo never flashes at its natural size.
    image.style.visibility = 'visible'
  }

  const toolbar = (
    <div className="flex shrink-0 items-center gap-1 border-b border-border bg-surface px-2 py-1">
      <button type="button" onClick={() => zoomBy(1 / ZOOM_STEP)} aria-label={t('receipts.zoomOut')} className={iconButtonClass}>
        <ZoomOut size={14} strokeWidth={1.5} aria-hidden="true" />
      </button>
      <button type="button" onClick={() => zoomBy(ZOOM_STEP)} aria-label={t('receipts.zoomIn')} className={iconButtonClass}>
        <ZoomIn size={14} strokeWidth={1.5} aria-hidden="true" />
      </button>
      <button type="button" onClick={turnClockwise} aria-label={t('receipts.rotate')} className={iconButtonClass}>
        <RotateCw size={14} strokeWidth={1.5} aria-hidden="true" />
      </button>
      <button type="button" onClick={fitToViewport} aria-label={t('receipts.fit')} className={iconButtonClass}>
        <Maximize size={14} strokeWidth={1.5} aria-hidden="true" />
      </button>
      {onClose && (
        <button type="button" onClick={onClose} aria-label={t('receipts.closeViewer')} className={`${iconButtonClass} ml-auto`}>
          <X size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      )}
    </div>
  )

  const photo = (
    <div
      ref={surfaceRef}
      role="application"
      aria-label={t('receipts.viewerLabel')}
      tabIndex={0}
      className="relative flex min-h-0 flex-1 touch-none select-none items-center justify-center overflow-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => endPointer(e, false)}
      onPointerCancel={(e) => endPointer(e, true)}
    >
      {/* A leaf target: the photo is never dragged as a file, only panned. */}
      <img
        key={src}
        ref={imageRef}
        src={src}
        alt={t('receipts.photoAlt')}
        aria-describedby={values.length > 0 ? valuesId : undefined}
        draggable={false}
        decoding="async"
        onLoad={handleLoad}
        className="invisible max-w-none shrink-0 select-none will-change-transform"
      />
    </div>
  )

  const description = values.length > 0 && (
    <div id={valuesId} className="sr-only">
      <p>{t('receipts.readValuesIntro')}</p>
      <dl>
        {values.map((item) => (
          <div key={`${item.label} ${item.value}`}>
            <dt>{item.label}</dt>
            <dd>{item.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )

  if (onClose) {
    return (
      <>
        <div className="fixed inset-0 z-modal-backdrop bg-scrim backdrop-blur-sm" aria-hidden="true" />
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label={t('receipts.photoAlt')}
          tabIndex={-1}
          onKeyDown={handleKey}
          className="fixed inset-0 z-modal flex flex-col pt-safe outline-hidden"
        >
          {toolbar}
          {photo}
          {description}
        </div>
      </>
    )
  }

  return (
    <section
      aria-label={t('receipts.photoAlt')}
      onKeyDown={handleKey}
      className={`flex h-full flex-col border border-border bg-surface rounded-sm${className ? ` ${className}` : ''}`}
    >
      {toolbar}
      {photo}
      {description}
    </section>
  )
}
