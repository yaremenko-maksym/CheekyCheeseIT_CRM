import { afterEach, describe, expect, it, vi } from 'vitest'
import { spyOnScroll } from '@/test/scroll-spy'
import { focusFirstInvalid, focusFirstInvalidInDialog } from '../focus-first-invalid'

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

  it('takes a button marked as a wrong field, in document order with the inputs', () => {
    const root = mount(
      '<button id="ok">x</button><button id="file" data-invalid-field="true">x</button><input id="a" aria-invalid="true" />',
    )
    expect(focusFirstInvalid(root)).toBe(true)
    expect(document.activeElement).toBe(root.querySelector('#file'))
    expect(focusFirstInvalid(root, '#a')).toBe(true)
    expect(document.activeElement).toBe(root.querySelector('#a'))
  })

  it('is a no-op without a root', () => {
    expect(focusFirstInvalid(null)).toBe(false)
  })
})

describe('focusFirstInvalidInDialog', () => {
  const RECEIPT_ERROR = '<p role="alert">other</p><p data-receipt-error="">receipt</p>'

  it('focuses a field that is marked after the call, and leaves the receipt error alone', async () => {
    const scrolled = spyOnScroll()
    focusFirstInvalidInDialog()
    const dialog = mount(
      `<div role="dialog"><input id="a" aria-invalid="true" />${RECEIPT_ERROR}</div>`,
    )
    const field = dialog.querySelector('#a')
    expect(await scrolled()).toEqual([[field, { block: 'center' }]])
    expect(document.activeElement).toBe(field)
  })

  it('finds the field in a sheet that stands over a dialog', async () => {
    const scrolled = spyOnScroll()
    const root = mount(
      '<div role="dialog"><input /></div><div role="dialog"><input id="a" aria-invalid="true" /></div>',
    )
    focusFirstInvalidInDialog()
    expect(await scrolled()).toEqual([[root.querySelector('#a'), { block: 'center' }]])
  })

  it('looks only at the listed fields, and not outside a dialog', async () => {
    const scrolled = spyOnScroll()
    mount(
      '<input id="a" aria-invalid="true" /><div role="dialog"><input id="b" aria-invalid="true" /></div>',
    )
    focusFirstInvalidInDialog('#a')
    expect(await scrolled()).toEqual([])
    expect(document.activeElement).toBe(document.body)
  })

  it('with no wrong field, brings the receipt error into view on every call', async () => {
    const scrolled = spyOnScroll()
    const root = mount(`<div role="dialog"><input />${RECEIPT_ERROR}</div>`)
    const error = root.querySelector('[data-receipt-error]')
    for (const _press of [1, 2]) {
      focusFirstInvalidInDialog()
      expect(await scrolled()).toEqual([[error, { block: 'nearest' }]])
    }
  })

  it('does nothing when nothing is wrong', async () => {
    const scrolled = spyOnScroll()
    const uncaught = vi.fn()
    window.addEventListener('error', uncaught)
    focusFirstInvalidInDialog()
    expect(await scrolled()).toEqual([])
    window.removeEventListener('error', uncaught)
    expect(uncaught).not.toHaveBeenCalled()
  })
})
