import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { msg } from '@lingui/core/macro'
import {
  IS_APPLE,
  SINGLE_KEY_STORAGE_KEY,
  isEditableTarget,
  useSearchShortcut,
  useShortcut,
  useSingleKeyShortcutsEnabled,
} from '@/lib/shortcuts'

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}): void {
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
  )
}

/** The platform's mod key (⌘ on Apple, Ctrl elsewhere). */
const MOD: KeyboardEventInit = IS_APPLE ? { metaKey: true } : { ctrlKey: true }

const created: HTMLElement[] = []
function mount<T extends HTMLElement>(el: T): T {
  document.body.appendChild(el)
  created.push(el)
  return el
}

/** A fresh module (the platform and the stored switch are read once, at import). */
async function importFor(platform: string) {
  vi.resetModules()
  vi.stubGlobal('navigator', { platform, userAgent: '' })
  try {
    return await import('@/lib/shortcuts')
  } finally {
    vi.unstubAllGlobals()
  }
}

beforeEach(() => {
  // The switch is module state; a test that turned it off must not leak into the next one.
  const { result, unmount } = renderHook(() => useSingleKeyShortcutsEnabled())
  act(() => result.current[1](true))
  unmount()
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

  it('mod shortcuts fire inside inputs', () => {
    const run = vi.fn()
    renderHook(() => useShortcut({ key: 'k', mod: true, label: msg`Палітра команд`, run }))
    const input = mount(document.createElement('input'))
    press(input, 'k', MOD)
    press(input, 'k')
    expect(run).toHaveBeenCalledTimes(1)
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
    press(document.body, 'k', MOD)
    expect(single).not.toHaveBeenCalled()
    expect(mod).toHaveBeenCalledTimes(1)

    act(() => result.current[1](true))
    press(document.body, 'c')
    expect(single).toHaveBeenCalledTimes(1)
  })

  it('reads the switch from storage on load', async () => {
    localStorage.setItem(SINGLE_KEY_STORAGE_KEY, 'false')
    const fresh = await importFor(navigator.platform)
    const { result } = renderHook(() => fresh.useSingleKeyShortcutsEnabled())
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
    expect(input).toHaveFocus()
    expect(ev.defaultPrevented).toBe(true)
  })
})

describe('review fixes (CR #1547)', () => {
  it('CR-M-1: the switch turns single keys off when storage throws', () => {
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError')
    }
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked })
    try {
      const run = vi.fn()
      renderHook(() => useShortcut({ key: 'c', label: msg`Створити`, run }))
      const { result } = renderHook(() => useSingleKeyShortcutsEnabled())
      act(() => result.current[1](false))
      expect(result.current[0]).toBe(false)
      press(document.body, 'c')
      expect(run).not.toHaveBeenCalled()
      act(() => result.current[1](true))
      expect(result.current[0]).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('CR-M-2: mod shortcuts and chords work on a Cyrillic layout (read from e.code)', () => {
    const palette = vi.fn()
    const sheet = vi.fn()
    const go = vi.fn()
    const help = vi.fn()
    renderHook(() => useShortcut({ key: 'k', mod: true, label: msg`Палітра команд`, run: palette }))
    renderHook(() => useShortcut({ key: '/', mod: true, label: msg`Скорочення`, run: sheet }))
    renderHook(() => useShortcut({ key: 'g f', label: msg`Фінанси`, run: go }))
    renderHook(() => useShortcut({ key: '?', label: msg`Скорочення`, run: help }))

    press(document.body, 'л', { code: 'KeyK', ...MOD })
    press(document.body, '.', { code: 'Slash', ...MOD })
    press(document.body, 'п', { code: 'KeyG' })
    press(document.body, 'а', { code: 'KeyF' })
    // `?` keeps its e.key: Shift+Slash on a US layout must not read as `/`.
    press(document.body, '?', { code: 'Slash', shiftKey: true })
    expect(palette).toHaveBeenCalledTimes(1)
    expect(sheet).toHaveBeenCalledTimes(1)
    expect(go).toHaveBeenCalledTimes(1)
    expect(help).toHaveBeenCalledTimes(1)
  })

  it('CR-M-2: a printable e.key wins over e.code (Dvorak, Caps Lock); only a non-ASCII or named key reads e.code', () => {
    const k = vi.fn()
    const c = vi.fn()
    const yo = vi.fn()
    renderHook(() => useShortcut({ key: 'k', mod: true, label: msg`Палітра команд`, run: k }))
    renderHook(() => useShortcut({ key: 'c', label: msg`Створити`, run: c }))
    renderHook(() => useShortcut({ key: 'ё', label: msg`Створити`, run: yo }))

    // Dvorak: the `k` character sits on the physical T key; the character is what counts.
    press(document.body, 'k', { code: 'KeyT', ...MOD })
    // Caps Lock: `C` is still the `c` shortcut.
    press(document.body, 'C', { code: 'KeyC' })
    // A multi-character key name (a dead or unidentified key) reads the physical letter.
    press(document.body, 'Unidentified', { code: 'KeyK', ...MOD })
    // A non-ASCII character on a non-letter key falls back to e.key, and does not throw.
    press(document.body, 'ё', { code: 'Backquote' })
    expect(k).toHaveBeenCalledTimes(2)
    expect(c).toHaveBeenCalledTimes(1)
    expect(yo).toHaveBeenCalledTimes(1)
  })

  it('a keydown dispatched on the document itself (no element target) still runs', () => {
    const run = vi.fn()
    renderHook(() => useShortcut({ key: 'c', label: msg`Створити`, run }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }))
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('CR-M-3: single keys never fire from an open listbox, menu, combobox, grid or tree', () => {
    const run = vi.fn()
    renderHook(() => useShortcut({ key: 'c', label: msg`Створити`, run }))
    for (const role of ['listbox', 'menu', 'menubar', 'combobox', 'grid', 'tree']) {
      const widget = mount(document.createElement('div'))
      widget.setAttribute('role', role)
      const item = document.createElement('div')
      widget.appendChild(item)
      press(item, 'c')
    }
    expect(run).not.toHaveBeenCalled()
  })

  it('L-b: Shift+G does not start a chord', () => {
    const go = vi.fn()
    const filter = vi.fn()
    renderHook(() => useShortcut({ key: 'g f', label: msg`Фінанси`, run: go }))
    renderHook(() => useShortcut({ key: 'f', label: msg`Фільтр`, run: filter }))
    press(document.body, 'G', { shiftKey: true })
    press(document.body, 'f')
    expect(go).not.toHaveBeenCalled()
    expect(filter).toHaveBeenCalledTimes(1)
  })

  it('L-a: on macOS only Cmd is the mod key, so Ctrl+K stays kill-line', async () => {
    const mac = await importFor('MacIntel')
    expect(mac.IS_APPLE).toBe(true)
    const run = vi.fn()
    renderHook(() => mac.useShortcut({ key: 'k', mod: true, label: msg`Палітра команд`, run }))
    const input = mount(document.createElement('input'))
    press(input, 'k', { ctrlKey: true })
    press(input, 'k', { ctrlKey: true, metaKey: true })
    expect(run).not.toHaveBeenCalled()
    press(input, 'k', { metaKey: true })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('L-a: elsewhere only Ctrl is the mod key', async () => {
    const win = await importFor('Win32')
    expect(win.IS_APPLE).toBe(false)
    const run = vi.fn()
    renderHook(() => win.useShortcut({ key: 'k', mod: true, label: msg`Палітра команд`, run }))
    press(document.body, 'k', { metaKey: true })
    press(document.body, 'k', { ctrlKey: true, metaKey: true })
    expect(run).not.toHaveBeenCalled()
    press(document.body, 'k', { ctrlKey: true })
    expect(run).toHaveBeenCalledTimes(1)
  })
})
