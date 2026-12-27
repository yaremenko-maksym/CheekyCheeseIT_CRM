import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSearchText } from '@/hooks/use-search-text'

/** A field over an address that follows only when the test says so. */
function field(address = '') {
  const write = vi.fn()
  const hook = renderHook(({ value }) => useSearchText(value, write), {
    initialProps: { value: address },
  })
  return {
    write,
    text: () => hook.result.current.text,
    type: (next: string) => act(() => hook.result.current.type(next)),
    address: (value: string) => hook.rerender({ value }),
  }
}

describe('useSearchText', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('starts with the text of the address', () => {
    expect(field('коваль').text()).toBe('коваль')
  })

  it('shows a letter at once and writes it to the address', () => {
    const search = field()
    search.type('к')
    expect(search.text()).toBe('к')
    expect(search.write.mock.calls).toEqual([['к']])
  })

  it('an address that is behind takes nothing back', () => {
    const search = field()
    for (const text of ['k', 'ko', 'kov', 'kova']) search.type(text)
    for (const late of ['k', 'kov', 'kova']) {
      search.address(late)
      expect(search.text()).toBe('kova')
    }
  })

  it('a change from outside reaches the field, also while the address is behind', () => {
    const search = field()
    search.type('k')
    search.address('k')
    search.address('')
    expect(search.text()).toBe('')
    search.type('a')
    search.type('ab')
    search.address('senior')
    expect(search.text()).toBe('senior')
  })

  it('back to a text that was typed before is a change from outside', () => {
    const search = field()
    for (const text of ['a', 'ab', 'a', 'ab']) search.type(text)
    search.address('ab')
    search.address('a')
    expect(search.text()).toBe('a')
  })

  it('back to a text the address has passed is a change from outside, while the rest is on its way', () => {
    const search = field()
    for (const text of ['a', 'ab', 'abc']) search.type(text)
    search.address('ab')
    search.address('a')
    expect(search.text()).toBe('a')
  })

  it('after a change from outside the field follows the address again', () => {
    const search = field()
    for (const text of ['a', 'ab', 'abc']) search.type(text)
    search.address('senior')
    search.address('ab')
    expect(search.text()).toBe('ab')
  })

  it('what the address never took is forgotten two seconds after the last letter', () => {
    const search = field()
    // The field was open for a while before.
    act(() => vi.advanceTimersByTime(5000))
    search.type('a')
    act(() => vi.advanceTimersByTime(1900))
    for (const text of ['ab', 'abc']) search.type(text)
    act(() => vi.advanceTimersByTime(1900))
    search.address('a')
    expect(search.text()).toBe('abc')
    act(() => vi.advanceTimersByTime(2000))
    search.address('ab')
    expect(search.text()).toBe('ab')
  })
})
