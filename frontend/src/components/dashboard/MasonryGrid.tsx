import { useLayoutEffect, useRef, type ReactNode } from 'react'

/** Space between cards, in px; the columns use the same (gap-x-4). */
const GAP = 16

interface MasonryItem {
  key: string
  /** Spans every column. */
  full: boolean
  node: ReactNode
}

/** Cards in columns without holes: each card goes under the shortest column,
 *  so a short card never leaves space beside a tall one. The DOM keeps the
 *  given order, which is also the reading and Tab order.
 *
 *  The grid has rows of 1px and a card spans as many as it is tall. Heights
 *  come from a ResizeObserver, because a card grows when its data arrives. */
export default function MasonryGrid({ items }: { items: MasonryItem[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const order = items.map((item) => item.key + (item.full ? '+' : '')).join()

  useLayoutEffect(() => {
    const root = ref.current
    if (root === null) return
    const cells = Array.from(root.children) as HTMLElement[]
    const place = () => {
      const columnCount = getComputedStyle(root).gridTemplateColumns.split(' ').length
      const columnEnds = new Array<number>(columnCount).fill(0)
      for (const cell of cells) {
        const full = cell.dataset.full === 'true' || columnCount === 1
        const height = Math.ceil(cell.firstElementChild?.getBoundingClientRect().height ?? 0)
        const start = full ? Math.max(...columnEnds) : Math.min(...columnEnds)
        const column = columnEnds.indexOf(start)
        const end = start + height + GAP
        cell.style.gridColumn = full ? '1 / -1' : String(column + 1)
        cell.style.gridRow = `${start + 1} / ${end + 1}`
        if (full) columnEnds.fill(end)
        else columnEnds[column] = end
      }
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(root)
    cells.forEach((cell) => cell.firstElementChild && observer.observe(cell.firstElementChild))
    return () => observer.disconnect()
  }, [order])

  return (
    <div ref={ref} className="grid auto-rows-[1px] grid-cols-1 items-start gap-x-4 md:grid-cols-2 min-[108rem]:grid-cols-3">
      {items.map((item) => (
        <div key={item.key} data-full={item.full} className="min-w-0">
          <div>{item.node}</div>
        </div>
      ))}
    </div>
  )
}
