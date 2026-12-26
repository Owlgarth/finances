import { describe, expect, it } from 'vitest'
import { frameBox, placeTourCard } from './tour'

const PHONE = { width: 375, height: 812 }
const DESKTOP = { width: 1440, height: 900 }
const CARD = { width: 320, height: 200 }

describe('placeTourCard', () => {
  it('centers a card without a highlight', () => {
    expect(placeTourCard(null, CARD, DESKTOP)).toEqual({ top: 350, left: 560 })
  })

  it('sits beside a sidebar row', () => {
    expect(placeTourCard({ top: 300, left: 0, width: 240, height: 40 }, CARD, DESKTOP)).toEqual({ top: 300, left: 252 })
  })

  it('stays on screen beside the last sidebar row', () => {
    expect(placeTourCard({ top: 860, left: 0, width: 240, height: 40 }, CARD, DESKTOP).top).toBe(684)
  })

  it('goes below a button near the right edge and keeps the margin', () => {
    expect(placeTourCard({ top: 40, left: 1300, width: 120, height: 32 }, CARD, DESKTOP)).toEqual({ top: 84, left: 1104 })
  })

  it('goes above the phone bottom bar', () => {
    expect(placeTourCard({ top: 750, left: 225, width: 75, height: 60 }, CARD, PHONE)).toEqual({ top: 538, left: 39 })
  })

  it('goes to the bottom of the screen when the element fills it', () => {
    expect(placeTourCard({ top: 0, left: 0, width: 375, height: 812 }, CARD, PHONE)).toEqual({ top: 596, left: 16 })
  })
})

describe('frameBox', () => {
  it('leaves a little space around the element and never leaves the screen', () => {
    expect(frameBox({ top: 100, left: 100, width: 50, height: 20 }, PHONE)).toEqual({ top: 96, left: 96, width: 58, height: 28 })
    expect(frameBox({ top: -30, left: 0, width: 375, height: 2000 }, PHONE)).toEqual({ top: 0, left: 0, width: 375, height: 812 })
  })
})
