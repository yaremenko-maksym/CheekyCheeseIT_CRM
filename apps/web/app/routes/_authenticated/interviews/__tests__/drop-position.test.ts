import { describe, expect, it } from 'vitest'
import type { InterviewDto } from '@crm/shared'
import { currentPosition, dropPosition } from '../drop-position'

const card = (id: string, seniorId: string): InterviewDto => ({ id, seniorId }) as InterviewDto

// One stage in "all" mode, as displayed: seniors A and B interleaved.
const a0 = card('a0', 'A')
const b0 = card('b0', 'B')
const a1 = card('a1', 'A')
const b1 = card('b1', 'B')
const a2 = card('a2', 'A')
const column = [a0, b0, a1, b1, a2]

describe('dropPosition', () => {
  it('counts only the dragged senior’s cards before the slot, from another stage', () => {
    const x = card('x', 'A')
    expect(dropPosition(column, x, 'a0')).toBe(0)
    // over b1 (display slot 3): a0 and a1 of senior A are before it
    expect(dropPosition(column, x, 'b1')).toBe(2)
    // a B card dropped on a2 has b0 and b1 before it
    expect(dropPosition(column, card('y', 'B'), 'a2')).toBe(2)
  })

  it('appends to the senior’s cards on a drop onto the column itself', () => {
    expect(dropPosition(column, card('x', 'A'), null)).toBe(3)
    expect(dropPosition(column, card('x', 'A'), 'SCREENING')).toBe(3)
    expect(dropPosition([], card('x', 'A'), null)).toBe(0)
  })

  it('takes the over card’s slot within the same stage, moving down and up', () => {
    // a0 dragged down onto b1: final order b0 a1 b1 a0 a2 → index 1 among A
    expect(dropPosition(column, a0, 'b1')).toBe(1)
    // a2 dragged up onto b0: final order a0 a2 b0 a1 b1 → index 1 among A
    expect(dropPosition(column, a2, 'b0')).toBe(1)
    // onto itself: unchanged
    expect(dropPosition(column, a1, 'a1')).toBe(currentPosition(column, a1))
  })
})

describe('currentPosition', () => {
  it('is the index among the same senior’s cards', () => {
    expect(currentPosition(column, a2)).toBe(2)
    expect(currentPosition(column, b1)).toBe(1)
    expect(currentPosition(column, card('z', 'A'))).toBe(-1)
  })
})
