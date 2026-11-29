import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { PullToRefresh } from '../pull-to-refresh'

beforeAll(() => loadCatalog('uk'), 60_000)

const originalMatchMedia = window.matchMedia

function stubDeviceClass(device: 'mobile' | 'desktop') {
  // Only the desktop query can match, so `mobile` is the fallback when it does not.
  window.matchMedia = ((query: string) => ({
    matches: device === 'desktop' && query === '(min-width: 64rem)',
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia
}

function dispatch(target: HTMLElement, type: string, clientY?: number) {
  // happy-dom drops the `touches` init of fireEvent, so the event is built by hand.
  const event = new Event(type, { bubbles: true, cancelable: true })
  const list = clientY === undefined ? [] : [{ clientY }]
  Object.defineProperty(event, 'touches', { value: list })
  Object.defineProperty(event, 'changedTouches', { value: list })
  act(() => {
    target.dispatchEvent(event)
  })
}

const START_Y = 100

/** A pull of `distance` pixels (before damping) from START_Y, then released. */
function pull(scroller: HTMLElement, distance: number) {
  dispatch(scroller, 'touchstart', START_Y)
  dispatch(scroller, 'touchmove', START_Y + distance)
  dispatch(scroller, 'touchend')
}

function renderPtr(onRefresh: () => Promise<unknown>) {
  const { unmount } = render(
    <PullToRefresh onRefresh={onRefresh}>
      <div>Рядки</div>
    </PullToRefresh>,
    { wrapper: I18nTestProvider },
  )
  const status = screen.getByRole('status')
  // The list scroller is the status line's parent; the gesture lives on it, not on a role.
  // eslint-disable-next-line testing-library/no-node-access
  const scroller = status.parentElement as HTMLElement
  return { scroller, status, unmount }
}

/** The lucide icon inside the status line (the only svg it renders). */
function iconOf(status: HTMLElement): Element {
  // The icon has no role or label; it is identified by being the status line's svg.
  // eslint-disable-next-line testing-library/no-node-access
  const icon = status.querySelector('svg')
  if (!icon) throw new Error('no icon in the status line')
  return icon
}

describe('PullToRefresh', () => {
  beforeEach(() => {
    stubDeviceClass('mobile')
  })

  afterEach(() => {
    window.matchMedia = originalMatchMedia
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('PullToRefresh calls onRefresh on a pull past threshold at scrollTop 0', () => {
    const onRefresh = vi.fn(() => Promise.resolve())
    const { scroller } = renderPtr(onRefresh)
    scroller.scrollTop = 0

    pull(scroller, 200)

    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('PullToRefresh is inert while a dialog is open', () => {
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('data-state', 'open')
    document.body.appendChild(dialog)

    const onRefresh = vi.fn(() => Promise.resolve())
    const { scroller } = renderPtr(onRefresh)
    scroller.scrollTop = 0

    pull(scroller, 200)

    expect(onRefresh).not.toHaveBeenCalled()
    dialog.remove()
  })

  it('PullToRefresh never calls location.reload', () => {
    const reload = vi.fn()
    const original = window.location.reload
    Object.defineProperty(window.location, 'reload', { configurable: true, value: reload })

    try {
      const onRefresh = vi.fn(() => Promise.resolve())
      const { scroller } = renderPtr(onRefresh)
      scroller.scrollTop = 0

      pull(scroller, 200)

      expect(reload).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(window.location, 'reload', { configurable: true, value: original })
    }
  })

  it('PullToRefresh is inert on tablet and desktop', () => {
    stubDeviceClass('desktop')
    const onRefresh = vi.fn(() => Promise.resolve())
    const { scroller, status } = renderPtr(onRefresh)

    pull(scroller, 200)

    expect(onRefresh).not.toHaveBeenCalled()
    expect(status.getAttribute('data-phase')).toBe('idle')
  })

  it('PullToRefresh shows the pulling label and the damped distance below the threshold', () => {
    const { scroller, status } = renderPtr(vi.fn(() => Promise.resolve()))

    dispatch(scroller, 'touchstart', START_Y)
    dispatch(scroller, 'touchmove', START_Y + 60)

    expect(status.getAttribute('data-phase')).toBe('pulling')
    expect(status.textContent).toBe('Потягніть, щоб оновити')
    expect(status.style.height).toBe('30px')
  })

  it('PullToRefresh arms at exactly the threshold and not one pixel short', () => {
    const { scroller, status } = renderPtr(vi.fn(() => Promise.resolve()))

    dispatch(scroller, 'touchstart', START_Y)
    dispatch(scroller, 'touchmove', START_Y + 127)
    expect(status.getAttribute('data-phase')).toBe('pulling')

    dispatch(scroller, 'touchmove', START_Y + 128)
    expect(status.getAttribute('data-phase')).toBe('armed')
    expect(status.textContent).toBe('Відпустіть, щоб оновити')
  })

  it('PullToRefresh refreshes on a release at exactly the threshold', () => {
    const onRefresh = vi.fn(() => Promise.resolve())
    const { scroller } = renderPtr(onRefresh)

    pull(scroller, 128)

    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('PullToRefresh drops back to idle on a move that carries no coordinates', () => {
    const { scroller, status } = renderPtr(vi.fn(() => Promise.resolve()))

    dispatch(scroller, 'touchstart', START_Y)
    dispatch(scroller, 'touchmove', START_Y + 60)
    expect(status.getAttribute('data-phase')).toBe('pulling')

    dispatch(scroller, 'touchmove')

    expect(status.getAttribute('data-phase')).toBe('idle')
    expect(status.style.height).toBe('0px')
  })

  it('PullToRefresh does not start a pull from a touch with no coordinates', () => {
    const onRefresh = vi.fn(() => Promise.resolve())
    const { scroller } = renderPtr(onRefresh)

    dispatch(scroller, 'touchstart', START_Y)
    dispatch(scroller, 'touchmove', START_Y + 60)
    dispatch(scroller, 'touchstart')
    dispatch(scroller, 'touchmove', START_Y + 200)
    dispatch(scroller, 'touchend')

    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('PullToRefresh caps the drawn distance', () => {
    const { scroller, status } = renderPtr(vi.fn(() => Promise.resolve()))

    dispatch(scroller, 'touchstart', START_Y)
    dispatch(scroller, 'touchmove', START_Y + 400)

    expect(status.style.height).toBe('96px')
  })

  it('PullToRefresh does not refresh on a release below the threshold', () => {
    const onRefresh = vi.fn(() => Promise.resolve())
    const { scroller, status } = renderPtr(onRefresh)

    pull(scroller, 60)

    expect(onRefresh).not.toHaveBeenCalled()
    expect(status.getAttribute('data-phase')).toBe('idle')
    expect(status.textContent).toBe('')
  })

  it('PullToRefresh ignores an upward move and a touch with no coordinates', () => {
    const onRefresh = vi.fn(() => Promise.resolve())
    const { scroller, status } = renderPtr(onRefresh)

    dispatch(scroller, 'touchstart', 200)
    dispatch(scroller, 'touchmove', 100)
    expect(status.getAttribute('data-phase')).toBe('idle')
    expect(status.style.height).toBe('0px')

    dispatch(scroller, 'touchmove')
    expect(status.getAttribute('data-phase')).toBe('idle')

    dispatch(scroller, 'touchend')
    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('PullToRefresh does not start a pull when the list is already scrolled', () => {
    const onRefresh = vi.fn(() => Promise.resolve())
    const { scroller, status } = renderPtr(onRefresh)
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 40 })

    pull(scroller, 200)

    expect(onRefresh).not.toHaveBeenCalled()
    expect(status.getAttribute('data-phase')).toBe('idle')
  })

  it('PullToRefresh shows the refreshing state, holds 50px and ignores a second pull', async () => {
    let finish: () => void = () => undefined
    const onRefresh = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const { scroller, status } = renderPtr(onRefresh)

    pull(scroller, 200)
    expect(status.getAttribute('data-phase')).toBe('refreshing')
    expect(status.textContent).toBe('Оновлення…')
    expect(status.style.height).toBe('50px')

    pull(scroller, 200)
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(status.getAttribute('data-phase')).toBe('refreshing')

    await act(async () => {
      finish()
    })
  })

  it('PullToRefresh shows the done label, then collapses after one second', async () => {
    vi.useFakeTimers()
    const onRefresh = vi.fn(() => Promise.resolve())
    const { scroller, status } = renderPtr(onRefresh)

    pull(scroller, 200)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(status.getAttribute('data-phase')).toBe('done')
    expect(status.textContent).toBe('Оновлено щойно')

    act(() => {
      vi.advanceTimersByTime(999)
    })
    expect(status.getAttribute('data-phase')).toBe('done')

    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(status.getAttribute('data-phase')).toBe('idle')
  })

  it('PullToRefresh turns the arrow yellow and rotates it 180° when armed, still under reduced motion', () => {
    const { scroller, status } = renderPtr(vi.fn(() => Promise.resolve()))

    dispatch(scroller, 'touchstart', START_Y)
    dispatch(scroller, 'touchmove', START_Y + 128)

    const icon = iconOf(status)
    expect(icon.getAttribute('class')).toContain('rotate-180')
    expect(icon.getAttribute('class')).toContain('text-primary')
    expect(icon.getAttribute('class')).toContain('motion-reduce:rotate-0')
  })

  it('PullToRefresh keeps the arrow upright and grey while pulling', () => {
    const { scroller, status } = renderPtr(vi.fn(() => Promise.resolve()))

    dispatch(scroller, 'touchstart', START_Y)
    dispatch(scroller, 'touchmove', START_Y + 60)

    const icon = iconOf(status)
    expect(icon.getAttribute('class')).not.toContain('rotate-180')
    expect(icon.getAttribute('class')).not.toContain('text-primary')
  })

  it('PullToRefresh shows a spinner while refreshing, stopped under reduced motion', () => {
    const { scroller, status } = renderPtr(() => new Promise<void>(() => undefined))

    pull(scroller, 200)

    const icon = iconOf(status)
    expect(icon.getAttribute('class')).toContain('animate-spin')
    expect(icon.getAttribute('class')).toContain('motion-reduce:animate-none')
  })

  it('PullToRefresh does not arm when the list scrolled during the gesture', () => {
    const onRefresh = vi.fn(() => Promise.resolve())
    const { scroller, status } = renderPtr(onRefresh)

    dispatch(scroller, 'touchstart', START_Y)
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 40 })
    dispatch(scroller, 'touchmove', START_Y + 200)
    expect(status.getAttribute('data-phase')).toBe('idle')

    dispatch(scroller, 'touchend')
    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('PullToRefresh resets the pull on touchcancel', () => {
    const { scroller, status } = renderPtr(vi.fn(() => Promise.resolve()))

    dispatch(scroller, 'touchstart', START_Y)
    dispatch(scroller, 'touchmove', START_Y + 60)
    expect(status.getAttribute('data-phase')).toBe('pulling')

    dispatch(scroller, 'touchcancel')

    expect(status.getAttribute('data-phase')).toBe('idle')
    expect(status.style.height).toBe('0px')
  })

  it('PullToRefresh clears the done timer on unmount', async () => {
    vi.useFakeTimers()
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout')
    const { scroller, status, unmount } = renderPtr(vi.fn(() => Promise.resolve()))

    pull(scroller, 200)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(status.getAttribute('data-phase')).toBe('done')

    unmount()

    expect(clearTimeoutSpy).toHaveBeenCalled()
  })

  it('PullToRefresh schedules no done timer when the refresh settles after unmount', async () => {
    let finish: () => void = () => undefined
    const onRefresh = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout')
    const { scroller, unmount } = renderPtr(onRefresh)

    pull(scroller, 200)
    unmount()
    await act(async () => {
      finish()
    })

    expect(setTimeoutSpy.mock.calls.some(([, delay]) => delay === 1000)).toBe(false)
  })

  it('PullToRefresh does not start a pull that began while the list was scrolled, even if it returns to the top', () => {
    const onRefresh = vi.fn(() => Promise.resolve())
    const { scroller } = renderPtr(onRefresh)
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 40 })
    dispatch(scroller, 'touchstart', START_Y)
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 0 })

    dispatch(scroller, 'touchmove', START_Y + 200)
    dispatch(scroller, 'touchend')

    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('PullToRefresh does not even arm on tablet and desktop', () => {
    stubDeviceClass('desktop')
    const { scroller, status } = renderPtr(vi.fn(() => Promise.resolve()))

    dispatch(scroller, 'touchstart', START_Y)
    dispatch(scroller, 'touchmove', START_Y + 200)

    expect(status.getAttribute('data-phase')).toBe('idle')
  })

  it('PullToRefresh ignores touchcancel while a refresh runs', () => {
    const { scroller, status } = renderPtr(() => new Promise<void>(() => undefined))

    pull(scroller, 200)
    dispatch(scroller, 'touchcancel')

    expect(status.getAttribute('data-phase')).toBe('refreshing')
  })

  it('PullToRefresh holds the done label open at 50px, then collapses after one second', async () => {
    vi.useFakeTimers()
    const { scroller, status } = renderPtr(vi.fn(() => Promise.resolve()))

    pull(scroller, 200)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(status.getAttribute('data-phase')).toBe('done')
    expect(status.style.height).toBe('50px')
    expect(status.textContent).toBe('Оновлено щойно')

    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(status.getAttribute('data-phase')).toBe('idle')
    expect(status.style.height).toBe('0px')
  })

  it('PullToRefresh shows no icon in the done state', async () => {
    vi.useFakeTimers()
    const { scroller, status } = renderPtr(vi.fn(() => Promise.resolve()))

    pull(scroller, 200)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(status.getAttribute('data-phase')).toBe('done')
    // eslint-disable-next-line testing-library/no-node-access
    expect(status.querySelector('svg')).toBeNull()
  })

  it('PullToRefresh keeps the pulling arrow muted', () => {
    const { scroller, status } = renderPtr(vi.fn(() => Promise.resolve()))

    dispatch(scroller, 'touchstart', START_Y)
    dispatch(scroller, 'touchmove', START_Y + 60)

    expect(iconOf(status).getAttribute('class')).toContain('text-muted-foreground')
  })

  it('PullToRefresh clears no timer on unmount when no refresh ran', () => {
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout')
    const { unmount } = renderPtr(vi.fn(() => Promise.resolve()))

    unmount()

    expect(clearTimeoutSpy.mock.calls.some(([id]) => id === undefined)).toBe(false)
  })

  it('PullToRefresh returns to idle without throwing when the refresh fails', async () => {
    const onRefresh = vi.fn(() => Promise.reject(new Error('network')))
    const { scroller, status } = renderPtr(onRefresh)

    pull(scroller, 200)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(status.getAttribute('data-phase')).toBe('idle')
  })
})
