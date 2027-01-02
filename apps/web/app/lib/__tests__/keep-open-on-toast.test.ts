import { afterEach, describe, expect, it, vi } from 'vitest'
import { keepOpenOnToast } from '../keep-open-on-toast'

/** Radix hands over an event whose `target` is whatever was pressed or got the focus. */
function pressOn(target: EventTarget | null) {
  const event = new Event('outside', { cancelable: true })
  Object.defineProperty(event, 'target', { value: target })
  const own = vi.fn()
  keepOpenOnToast(own)(event)
  expect(own).toHaveBeenCalledExactlyOnceWith(event)
  return { keptOpen: event.defaultPrevented }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('keepOpenOnToast', () => {
  const render = () => {
    document.body.innerHTML =
      '<ol data-sonner-toaster><li><button>toast</button></li></ol><p>page</p>'
    return {
      toast: document.querySelector('button')!,
      page: document.querySelector('p')!,
    }
  }

  it('keeps the dialog open for a press on a toast, its own text included', () => {
    const { toast } = render()
    expect(pressOn(toast).keptOpen).toBe(true)
    expect(pressOn(toast.firstChild).keptOpen).toBe(true)
  })

  it('lets any other press close the dialog', () => {
    const { page } = render()
    expect(pressOn(page).keptOpen).toBe(false)
    expect(pressOn(page.firstChild).keptOpen).toBe(false)
  })

  it.each([
    ['document', () => document],
    ['window', () => window],
    ['a detached text node', () => document.createTextNode('x')],
    ['null', () => null],
  ])('does not throw when the target is %s', (_name, target) => {
    render()
    expect(pressOn(target()).keptOpen).toBe(false)
  })

  it('keeps the dialog open while a question stands over it, and only then', () => {
    const { page } = render()
    const question = document.createElement('div')
    question.setAttribute('role', 'alertdialog')
    question.dataset.state = 'open'
    document.body.append(question)
    expect(pressOn(page).keptOpen).toBe(true)
    question.dataset.state = 'closed'
    expect(pressOn(page).keptOpen).toBe(false)
  })

  it('works without a handler of the caller', () => {
    const { toast } = render()
    const event = new Event('outside', { cancelable: true })
    Object.defineProperty(event, 'target', { value: toast })
    keepOpenOnToast()(event)
    expect(event.defaultPrevented).toBe(true)
  })
})
