import { afterEach, describe, expect, it, vi } from 'vitest'
import { spyOnScroll } from '@/test/scroll-spy'
import { focusFirstInvalid, scrollToReceiptError } from '../focus-first-invalid'

function mount(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html
  document.body.appendChild(root)
  return root
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('focusFirstInvalid', () => {
  it('focuses the FIRST control marked aria-invalid and scrolls it into view', () => {
    const root = mount(
      '<input id="ok" /><input id="a" aria-invalid="true" /><input id="b" aria-invalid="true" />',
    )
    const first = root.querySelector<HTMLInputElement>('#a')!
    const scroll = vi.fn()
    first.scrollIntoView = scroll
    expect(focusFirstInvalid(root)).toBe(true)
    expect(document.activeElement).toBe(first)
    expect(scroll).toHaveBeenCalledWith({ block: 'center' })
  })

  it('focuses without the browser scroll, leaving the centring to scrollIntoView', () => {
    const root = mount('<input id="a" aria-invalid="true" />')
    const el = root.querySelector<HTMLInputElement>('#a')!
    const order: string[] = []
    const focus = vi.spyOn(el, 'focus').mockImplementation(() => order.push('focus'))
    el.scrollIntoView = vi.fn(() => order.push('scroll'))
    focusFirstInvalid(root)
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(el.scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
    expect(order).toEqual(['focus', 'scroll'])
  })

  it('ignores aria-invalid="false" and leaves focus alone when nothing is invalid', () => {
    const root = mount('<button id="next">Next</button><input aria-invalid="false" />')
    const next = root.querySelector<HTMLButtonElement>('#next')!
    next.focus()
    expect(focusFirstInvalid(root)).toBe(false)
    expect(document.activeElement).toBe(next)
  })

  it('with a list of fields, passes over an invalid control that is not in it', () => {
    const root = mount(
      '<input id="other" aria-invalid="true" /><input id="a" /><input id="b" aria-invalid="true" />',
    )
    expect(focusFirstInvalid(root, '#a')).toBe(false)
    expect(focusFirstInvalid(root, '#a, #b')).toBe(true)
    expect(document.activeElement).toBe(root.querySelector('#b'))
  })

  it('is a no-op without a root', () => {
    expect(focusFirstInvalid(null)).toBe(false)
  })
})

describe('scrollToReceiptError', () => {
  it('brings into view an error that is rendered after the call, on every call', async () => {
    const scrolled = spyOnScroll()
    scrollToReceiptError()
    const error = mount('<p role="alert">other</p><p data-receipt-error="">receipt</p>').lastChild
    expect(await scrolled()).toEqual([[error, { block: 'nearest' }]])

    scrollToReceiptError()
    expect(await scrolled()).toEqual([[error, { block: 'nearest' }]])
  })

  it('does nothing when no receipt error is on screen', async () => {
    const scrolled = spyOnScroll()
    const uncaught = vi.fn()
    window.addEventListener('error', uncaught)
    scrollToReceiptError()
    expect(await scrolled()).toEqual([])
    window.removeEventListener('error', uncaught)
    expect(uncaught).not.toHaveBeenCalled()
  })
})
