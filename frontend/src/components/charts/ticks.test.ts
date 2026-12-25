import { describe, expect, it } from 'vitest'
import { axisScale, scaleY } from './ticks'

describe('axisScale', () => {
  it('starts at zero without negative values', () => {
    expect(axisScale(0, 900)).toEqual({ min: 0, max: 1000, ticks: [200, 400, 600, 800, 1000] })
  })

  it('covers negative values and includes zero', () => {
    expect(axisScale(-3000, 900)).toEqual({ min: -3000, max: 1000, ticks: [-3000, -2000, -1000, 0, 1000] })
  })

  it('ends at zero when every value is negative', () => {
    expect(axisScale(-3000, -100)).toEqual({ min: -3000, max: 0, ticks: [-3000, -2000, -1000, 0] })
  })

  it('keeps every value inside the plot', () => {
    for (const [low, high] of [[-55, 12500], [-8000, 12000], [-104250, 5000], [0, 0.4]]) {
      const scale = axisScale(low, high)
      expect(scaleY(scale, high, 150)).toBeGreaterThanOrEqual(0)
      expect(scaleY(scale, low, 150)).toBeLessThanOrEqual(150)
    }
  })
})
