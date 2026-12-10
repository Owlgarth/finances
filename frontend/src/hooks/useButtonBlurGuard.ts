import { useEffect, useRef, type FocusEvent } from 'react'

// An error stays hidden until a field's first invalid blur. A blur that a
// button caused is not one: pressing Add, Cancel or a panel's Close is the
// button's own action. Add shows every error through the submit, and Cancel
// must leave a pristine form without an error row that would move the
// button under the pointer between the press and the release. Two paths
// count as a button's: focus moving onto a button (Tab, or a press in a
// browser that focuses buttons), and a press that started on a button (in
// a browser that does not focus them, the blur carries no related target).
// A press that blurs no guarded field would leave the flag set and let a
// later keyboard-driven blur read as button-caused, so any keydown clears
// it: a keydown proves the pointer sequence is over, while clearing on
// pointerup would fire before the blur a touch tap causes and release the
// flag mid-press.
export function useButtonBlurGuard() {
  const pressedButtonRef = useRef(false)
  useEffect(() => {
    const mark = (e: PointerEvent) => {
      pressedButtonRef.current =
        e.target instanceof Element && e.target.closest('button') !== null
    }
    const clear = () => {
      pressedButtonRef.current = false
    }
    document.addEventListener('pointerdown', mark, true)
    document.addEventListener('keydown', clear, true)
    return () => {
      document.removeEventListener('pointerdown', mark, true)
      document.removeEventListener('keydown', clear, true)
    }
  }, [])
  return (e: FocusEvent<HTMLElement>): boolean => {
    const fromPress = pressedButtonRef.current
    pressedButtonRef.current = false
    const next = e.relatedTarget
    return fromPress || (next instanceof Element && next.closest('button') !== null)
  }
}
