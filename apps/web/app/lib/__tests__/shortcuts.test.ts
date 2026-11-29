import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { msg } from '@lingui/core/macro'
import {
  SINGLE_KEY_STORAGE_KEY,
  isEditableTarget,
  useSearchShortcut,
  useShortcut,
  useSingleKeyShortcutsEnabled,
} from '@/lib/shortcuts'

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
}

const created: HTMLElement[] = []
function mount<T extends HTMLElement>(el: T): T {
  document.body.appendChild(el)
  created.push(el)
  return el
}

beforeEach(() => {
  localStorage.removeItem(SINGLE_KEY_STORAGE_KEY)
})

afterEach(() => {
  for (const el of created.splice(0)) el.remove()
})

describe('isEditableTarget', () => {
  it('is true for text fields, contenteditable and CodeMirror, false otherwise', () => {
    const input = mount(document.createElement('input'))
    const textarea = mount(document.createElement('textarea'))
    const select = mount(document.createElement('select'))
    const editable = mount(document.createElement('div'))
    editable.setAttribute('contenteditable', 'true')
    const cm = mount(document.createElement('div'))
    cm.className = 'cm-editor'
    const cmLine = document.createElement('span')
    cm.appendChild(cmLine)
    const checkbox = mount(document.createElement('input'))
    checkbox.type = 'checkbox'

    expect(isEditableTarget(input)).toBe(true)
    expect(isEditableTarget(textarea)).toBe(true)
    expect(isEditableTarget(select)).toBe(true)
    expect(isEditableTarget(editable)).toBe(true)
    expect(isEditableTarget(cmLine)).toBe(true)
    expect(isEditableTarget(checkbox)).toBe(false)
    expect(isEditableTarget(document.body)).toBe(false)
    expect(isEditableTarget(null)).toBe(false)
  })
})

describe('useShortcut', () => {
  it('ignores keys from editable targets', () => {
    const run = vi.fn()
    renderHook(() => useShortcut({ key: 'c', label: msg`Створити`, run }))

    const input = mount(document.createElement('input'))
    const textarea = mount(document.createElement('textarea'))
    const editable = mount(document.createElement('div'))
    editable.setAttribute('contenteditable', 'true')
    const cm = mount(document.createElement('div'))
    cm.className = 'cm-editor'
    const cmContent = document.createElement('div')
    cm.appendChild(cmContent)

    for (const target of [input, textarea, editable, cmContent]) press(target, 'c')
    expect(run).not.toHaveBeenCalled()

    press(document.body, 'c')
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('a single-key shortcut never fires with a modifier held (Cmd+C stays copy)', () => {
    const run = vi.fn()
    renderHook(() => useShortcut({ key: 'c', label: msg`Створити`, run }))
    press(document.body, 'c', { metaKey: true })
    press(document.body, 'c', { ctrlKey: true })
    press(document.body, 'c', { altKey: true })
    expect(run).not.toHaveBeenCalled()
  })

  it('mod shortcuts fire inside inputs, with Cmd or Ctrl', () => {
    const run = vi.fn()
    renderHook(() => useShortcut({ key: 'k', mod: true, label: msg`Палітра команд`, run }))
    const input = mount(document.createElement('input'))
    press(input, 'k', { metaKey: true })
    press(input, 'k', { ctrlKey: true })
    press(input, 'k')
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('single-key switch off disables them', () => {
    const single = vi.fn()
    const mod = vi.fn()
    renderHook(() => useShortcut({ key: 'c', label: msg`Створити`, run: single }))
    renderHook(() => useShortcut({ key: 'k', mod: true, label: msg`Палітра команд`, run: mod }))
    const { result } = renderHook(() => useSingleKeyShortcutsEnabled())
    expect(result.current[0]).toBe(true)

    act(() => result.current[1](false))
    expect(result.current[0]).toBe(false)
    expect(localStorage.getItem(SINGLE_KEY_STORAGE_KEY)).toBe('false')

    press(document.body, 'c')
    press(document.body, 'k', { metaKey: true })
    expect(single).not.toHaveBeenCalled()
    expect(mod).toHaveBeenCalledTimes(1)

    act(() => result.current[1](true))
    press(document.body, 'c')
    expect(single).toHaveBeenCalledTimes(1)
  })

  it('reads the switch from storage on load', () => {
    localStorage.setItem(SINGLE_KEY_STORAGE_KEY, 'false')
    const { result } = renderHook(() => useSingleKeyShortcutsEnabled())
    expect(result.current[0]).toBe(false)
  })

  it('stops firing after unmount', () => {
    const run = vi.fn()
    const { unmount } = renderHook(() => useShortcut({ key: 'c', label: msg`Створити`, run }))
    unmount()
    press(document.body, 'c')
    expect(run).not.toHaveBeenCalled()
  })

  it('a chord runs on its second key inside the window, and the first key alone does nothing', () => {
    vi.useFakeTimers()
    try {
      const go = vi.fn()
      const filter = vi.fn()
      renderHook(() => useShortcut({ key: 'g f', label: msg`Фінанси`, run: go }))
      renderHook(() => useShortcut({ key: 'f', label: msg`Фільтр`, run: filter }))

      press(document.body, 'g')
      press(document.body, 'f')
      expect(go).toHaveBeenCalledTimes(1)
      expect(filter).not.toHaveBeenCalled()

      press(document.body, 'f')
      expect(filter).toHaveBeenCalledTimes(1)

      press(document.body, 'g')
      vi.advanceTimersByTime(1100)
      press(document.body, 'f')
      expect(go).toHaveBeenCalledTimes(1)
      expect(filter).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('useSearchShortcut', () => {
  it('`/` focuses the screen search input and is not typed into it', () => {
    const input = mount(document.createElement('input'))
    renderHook(() => useSearchShortcut({ current: input }))
    const ev = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true })
    document.body.dispatchEvent(ev)
    expect(document.activeElement).toBe(input)
    expect(ev.defaultPrevented).toBe(true)
  })
})
