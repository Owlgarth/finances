// @vitest-environment happy-dom
import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import type { FocusEvent } from 'react'

import { useButtonBlurGuard } from './useButtonBlurGuard'

// The probe elements are built imperatively (no JSX text), so the suite adds
// no literal-string findings while still exercising the guard's real
// document-level listeners with connected nodes.
let input: HTMLInputElement
let otherInput: HTMLInputElement
let button: HTMLButtonElement

// The guard's classifier only reads relatedTarget, so a native FocusEvent
// stands in for React's synthetic wrapper here.
function blurWith(relatedTarget: EventTarget | null): FocusEvent<HTMLElement> {
  return new FocusEvent('blur', { relatedTarget }) as unknown as FocusEvent<HTMLElement>
}

beforeEach(() => {
  input = document.body.appendChild(document.createElement('input'))
  otherInput = document.body.appendChild(document.createElement('input'))
  button = document.body.appendChild(document.createElement('button'))
})

afterEach(() => {
  input.remove()
  otherInput.remove()
  button.remove()
})

describe('useButtonBlurGuard', () => {
  it('reads a blur caused by a press that started on a button', () => {
    const { result } = renderHook(() => useButtonBlurGuard())
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    expect(result.current(blurWith(null))).toBe(true)
  })

  it('reads a blur whose focus moved onto a button without any pointer press', () => {
    const { result } = renderHook(() => useButtonBlurGuard())
    expect(result.current(blurWith(button))).toBe(true)
  })

  it('consumes the press flag, so a later blur reads as a field blur', () => {
    const { result } = renderHook(() => useButtonBlurGuard())
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    expect(result.current(blurWith(null))).toBe(true)
    expect(result.current(blurWith(null))).toBe(false)
  })

  it('clears the press flag on any keydown, so a keyboard blur after a press reads as a field blur', () => {
    const { result } = renderHook(() => useButtonBlurGuard())
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    expect(result.current(blurWith(null))).toBe(false)
  })

  it('reads a press that started outside any button as a field blur', () => {
    const { result } = renderHook(() => useButtonBlurGuard())
    input.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    expect(result.current(blurWith(null))).toBe(false)
  })

  it('reads focus moving onto a non-button as a field blur', () => {
    const { result } = renderHook(() => useButtonBlurGuard())
    expect(result.current(blurWith(otherInput))).toBe(false)
  })
})
