import { afterEach, describe, expect, it, vi } from 'vitest'
import { spyOnScroll } from '@/test/scroll-spy'
import { focusFirstInvalid, focusRefusedField } from '../focus-first-invalid'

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

  it('is a no-op without a root', () => {
    expect(focusFirstInvalid(null)).toBe(false)
  })
})

describe('focusRefusedField', () => {
  it('focuses the field of the open dialog that is marked after the call', async () => {
    const scrolled = spyOnScroll()
    mount('<input aria-invalid="true" id="page" />')
    focusRefusedField()
    mount(
      '<div role="dialog" data-state="open"><input id="ok" /><button data-invalid="true" id="wrong"></button></div>',
    )
    const wrong = document.querySelector('#wrong')
    expect(await scrolled()).toEqual([[wrong, { block: 'center' }]])
    expect(document.activeElement).toBe(wrong)
  })

  it('takes the dialog opened last: a docked form stays open beside the page', async () => {
    const scrolled = spyOnScroll()
    mount('<div role="dialog" data-state="open"><input aria-invalid="true" id="docked" /></div>')
    mount('<div role="dialog" data-state="open"><input aria-invalid="true" id="asked" /></div>')
    mount('<div role="dialog" data-state="closed"><input aria-invalid="true" id="left" /></div>')
    focusRefusedField()
    expect(await scrolled()).toEqual([[document.querySelector('#asked'), { block: 'center' }]])
  })

  it('does nothing when the dialog has nothing to correct, or is closed by then', async () => {
    const scrolled = spyOnScroll()
    const uncaught = vi.fn()
    window.addEventListener('error', uncaught)
    mount('<input aria-invalid="true" />')
    focusRefusedField()
    expect(await scrolled()).toEqual([])
    window.removeEventListener('error', uncaught)
    expect(uncaught).not.toHaveBeenCalled()
  })
})
