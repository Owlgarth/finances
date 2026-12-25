import { useEffect, useState } from 'react'

/* The narrowest track the longest month word fits in (the uk `листоп.`,
   about 42px at the labels' 10px mono) - the same floor Columns.tsx uses to
   limit its columns. */
const MIN_TRACK = 44
/* Room for one label on a single line, with its year ("Jan 2026"). */
const LABEL_WIDTH = 52

/**
 * Decides which labels an axis of equal tracks shows. While every track can
 * hold a word, all labels show and may wrap. Narrower than that, only every
 * n-th label shows, on one line, counted back from the newest so the latest
 * month always has its name.
 *
 * Attach `labelRef` to the label grid; its width is measured.
 */
export function useAxisLabels(count: number) {
  // A state setter as the ref: the grid mounts only once the chart has data,
  // and the effect must run again at that moment.
  const [grid, setGrid] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState<number | null>(null)
  useEffect(() => {
    if (!grid) return
    const observer = new ResizeObserver(() => setWidth(grid.clientWidth))
    observer.observe(grid)
    return () => observer.disconnect()
  }, [grid])

  const track = width === null || count === 0 ? MIN_TRACK : width / count
  const stride = track >= MIN_TRACK ? 1 : Math.ceil(LABEL_WIDTH / track)
  return {
    labelRef: setGrid,
    showsLabel: (index: number) => (count - 1 - index) % stride === 0,
    labelClass: stride === 1 ? 'whitespace-normal break-words' : 'flex justify-center whitespace-nowrap',
  }
}
