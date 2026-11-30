import { describe, expect, it } from 'vitest'
import { holdReload, isReloadHeld } from '@/lib/reload-guard'

describe('reload-guard', () => {
  it('release is idempotent', () => {
    const other = holdReload('dirty-form')
    const r = holdReload('upload')
    r()
    r()
    expect(isReloadHeld()).toBe(true)
    other()
    expect(isReloadHeld()).toBe(false)
  })
})
