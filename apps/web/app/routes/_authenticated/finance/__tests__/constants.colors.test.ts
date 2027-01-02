import { describe, expect, it } from 'vitest'
import { STATUS_COLORS, TYPE_COLORS } from '../constants'

describe('STATUS_COLORS', () => {
  it.each(Object.entries(STATUS_COLORS))('%s has a full badge palette', (_status, classes) => {
    expect(classes).toMatch(/^bg-\S+ text-\S+ border-\S+$/)
  })
})

describe('TYPE_COLORS', () => {
  // An empty class leaves a type badge with no palette: every type needs bg, text and border.
  it.each(Object.entries(TYPE_COLORS))('%s has a full badge palette', (_type, classes) => {
    expect(classes).toMatch(/^bg-\S+ text-\S+ border-\S+$/)
  })

  it('covers the manager payout type (PR 7a)', () => {
    expect(TYPE_COLORS.MANAGER_PAYOUT).toMatch(/^bg-/)
  })
})
