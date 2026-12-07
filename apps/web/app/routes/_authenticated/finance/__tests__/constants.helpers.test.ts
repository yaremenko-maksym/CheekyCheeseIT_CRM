/** `tValues` falls back to the source message; `safeToUsd` converts into USD. */
import { describe, expect, it } from 'vitest'
import { safeToUsd, tValues } from '../constants'

describe('constants helpers', () => {
  it('tValues renders the source message when the catalog lacks the id', () => {
    expect(tValues({ id: 'test.not-in-catalog', message: 'Показати {count}' }, { count: 3 })).toBe(
      'Показати 3',
    )
  })

  it('safeToUsd converts a hryvnia amount into dollars', () => {
    const rates = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '2026-12-01' }
    expect(safeToUsd(400, 'UAH', rates)).toBe(10)
  })
})
