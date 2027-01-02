import { describe, expect, it } from 'vitest'
import { assertNotChangedSince } from './expected-updated-at'

const AT = '2026-12-25T10:00:00.123Z'
const STALE = {
  status: 409,
  response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
}

function outcome(stored: Date | null, expected: string | null | undefined): unknown {
  try {
    assertNotChangedSince(stored, expected)
    return 'passes'
  } catch (err) {
    return err
  }
}

describe('assertNotChangedSince', () => {
  it.each([
    ['nothing expected, a row', new Date(AT), undefined],
    ['nothing expected, no row', null, undefined],
    ['the same instant', new Date(AT), AT],
    ['the same instant in another offset', new Date(AT), '2026-12-25T12:00:00.123+02:00'],
    ['no row, as expected', null, null],
  ])('%s: passes', (_name, stored, expected) => {
    expect(outcome(stored, expected)).toBe('passes')
  })

  it.each([
    ['a millisecond later', new Date(AT), '2026-12-25T10:00:00.122Z'],
    ['no row expected, a row exists', new Date(AT), null],
    ['a row expected, none exists', null, AT],
  ])('%s: 409', (_name, stored, expected) => {
    expect(outcome(stored, expected)).toMatchObject(STALE)
  })
})
