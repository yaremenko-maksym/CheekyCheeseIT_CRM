/**
 * `useReturnFocus`: a stale opener must not outlive its close. Radix skips `onOpenAutoFocus` when
 * focus is already inside the content on open, so the previous opener would otherwise be reused.
 */
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useReturnFocus } from '../use-return-focus'

function button(label: string) {
  const el = document.createElement('button')
  el.textContent = label
  document.body.appendChild(el)
  return el
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('useReturnFocus', () => {
  it('returns focus to the opener captured on open', () => {
    const opener = button('A')
    const inside = button('inside')
    const { result } = renderHook(() => useReturnFocus(undefined, undefined))
    opener.focus()
    result.current.onOpenAutoFocus(new Event('focus', { cancelable: true }))
    // Focus moved into the surface, which is gone by close, so only opener.focus() can bring it back.
    inside.focus()
    inside.remove()
    expect(document.body).toHaveFocus()
    const close = new Event('focus', { cancelable: true })
    result.current.onCloseAutoFocus(close)
    expect(close.defaultPrevented).toBe(true)
    expect(opener).toHaveFocus()
  })

  it('leaves focus where the page put it while the surface closed', () => {
    const opener = button('A')
    const nextRow = button('next row')
    const { result } = renderHook(() => useReturnFocus(undefined, undefined))
    opener.focus()
    result.current.onOpenAutoFocus(new Event('focus', { cancelable: true }))
    nextRow.focus()
    const close = new Event('focus', { cancelable: true })
    result.current.onCloseAutoFocus(close)
    // Prevented, so Radix does not move it to its trigger either.
    expect(close.defaultPrevented).toBe(true)
    expect(nextRow).toHaveFocus()
  })

  it('does not reuse a previous opener when the next open skips onOpenAutoFocus', () => {
    const a = button('A')
    const inside = button('inside')
    const { result } = renderHook(() => useReturnFocus(undefined, undefined))
    // Open 1: focus on A, captured; close returns to A.
    a.focus()
    result.current.onOpenAutoFocus(new Event('focus', { cancelable: true }))
    result.current.onCloseAutoFocus(new Event('focus', { cancelable: true }))
    expect(a).toHaveFocus()
    // Open 2: focus is already inside the content, so Radix never calls onOpenAutoFocus.
    inside.focus()
    const close = new Event('focus', { cancelable: true })
    result.current.onCloseAutoFocus(close)
    expect(close.defaultPrevented).toBe(false)
    expect(a).not.toHaveFocus()
  })
})
