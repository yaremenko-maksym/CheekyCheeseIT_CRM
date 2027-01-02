import { vi } from 'vitest'

/** Radix keeps closed content mounted for its exit animation; the test DOM runs no CSS. */
export function holdExitAnimation(): void {
  const real = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const style = real(el, pseudo)
    if (el.getAttribute('role') !== 'dialog') return style
    return new Proxy(style, {
      get: (target, key) => {
        if (key === 'animationName')
          return el.getAttribute('data-state') === 'closed' ? 'exit' : 'enter'
        const value: unknown = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  })
}
