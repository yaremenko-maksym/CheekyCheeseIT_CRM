import { afterEach, describe, expect, it, vi } from 'vitest'
import { readCollapsed, writeCollapsed } from '../shell-ids'

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('sidebar collapsed preference', () => {
  it('round-trips through storage', () => {
    expect(readCollapsed()).toBe(false)
    writeCollapsed(true)
    expect(localStorage.getItem('sidebar-collapsed')).toBe('true')
    expect(readCollapsed()).toBe(true)
    writeCollapsed(false)
    expect(readCollapsed()).toBe(false)
  })

  it('reads as expanded when storage is blocked', () => {
    localStorage.setItem('sidebar-collapsed', 'true')
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(readCollapsed()).toBe(false)
  })

  it('writing while storage is blocked does not throw', () => {
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(() => writeCollapsed(true)).not.toThrow()
    expect(setItem).toHaveBeenCalledWith('sidebar-collapsed', 'true')
  })
})
