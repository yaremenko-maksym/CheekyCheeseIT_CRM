import { onTestFinished, vi } from 'vitest'

/**
 * Keeps a closed dialog on the screen, as its closing animation does in a browser: Radix waits for the
 * animation that begins when `data-state` turns to `closed`, and happy-dom has none.
 */
export function keepClosing(): void {
  const real = window.getComputedStyle.bind(window)
  const spy = vi.spyOn(window, 'getComputedStyle')
  onTestFinished(() => spy.mockRestore())
  spy.mockImplementation((element, pseudo) => {
    const style = real(element, pseudo)
    return new Proxy(style, {
      get(target, key) {
        if (key === 'animationName') return element.getAttribute('data-state') ?? 'none'
        const value: unknown = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  })
}
