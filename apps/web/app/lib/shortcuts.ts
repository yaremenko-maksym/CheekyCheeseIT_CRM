import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from 'react'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import type { Role } from '@/lib/route-access'
import { aDialogIsOpen } from '@/hooks/use-any-dialog-open'

/**
 * The one shortcut registry (shell-v2 «Shortcut sheet», F0-26): the key handler, the `?` sheet
 * and the palette rows all read it, so a key that is drawn is a key that works.
 *
 * WCAG 2.2 SC 2.1.4: a single-key shortcut (no Cmd/Ctrl) never fires from an editable target and
 * is switched off as a whole by the sheet's switch, stored on the device. Modifier shortcuts
 * (⌘K, ⌘/) are never switched off, so the sheet that turns single keys back on stays reachable.
 */

export interface Shortcut {
  /** `e.key`, lower-case for letters; a space-separated pair is a chord (`'g f'`: G, then F). */
  key: string
  /** Cmd on macOS, Ctrl elsewhere. */
  mod?: boolean
  label: MessageDescriptor
  run: () => void
  roles?: readonly Role[]
  /** Where the sheet lists it; omitted = not listed. */
  group?: ShortcutGroup
  /** Links a shortcut to a palette row (the palette shows its keys). */
  id?: string
}

export type ShortcutGroup = 'general' | 'navigate' | 'list'

export interface PaletteAction {
  id: string
  label: MessageDescriptor
  group: 'navigate' | 'page'
  run: () => void
}

export const SINGLE_KEY_STORAGE_KEY = 'crm.shortcuts.singleKey'
const CHORD_WINDOW_MS = 1000

// ── tiny external stores ────────────────────────────────────────────────────

/** A minimal external store for `useSyncExternalStore`. */
export function createStore<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set: (next: T) => {
      value = next
      for (const l of [...listeners]) l()
    },
    subscribe: (l: () => void) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
  }
}

const shortcuts = createStore<readonly Shortcut[]>([])
const pageActions = createStore<readonly PaletteAction[]>([])

// ── editable targets ────────────────────────────────────────────────────────

const NON_TEXT_INPUTS = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
])

/** True for a text field, a select, `[contenteditable]` and anything inside CodeMirror. */
export function isEditableTarget(t: EventTarget | null): boolean {
  if (!(t instanceof Element)) return false
  if (t instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(t.type)
  if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return true
  return t.closest('[contenteditable]:not([contenteditable="false"]), .cm-editor') !== null
}

// ── the single-key switch ───────────────────────────────────────────────────

/** The stored switch, default on; exported for its test (module code runs once, at import). */
export function readSingleKey(): boolean {
  try {
    return localStorage.getItem(SINGLE_KEY_STORAGE_KEY) !== 'false'
  } catch {
    return true
  }
}

// The value lives here, so the switch holds for the session even when storage throws (CR-M-1).
let singleKeyOn = readSingleKey()
const singleKey = createStore(0)

function setSingleKey(v: boolean): void {
  singleKeyOn = v
  try {
    localStorage.setItem(SINGLE_KEY_STORAGE_KEY, String(v))
  } catch {
    // Storage blocked: `singleKeyOn` still holds for this session.
  }
  // Stryker disable next-line ArithmeticOperator: the counter only has to change to notify subscribers; -1 changes it as well.
  singleKey.set(singleKey.get() + 1)
}

/** `localStorage 'crm.shortcuts.singleKey'`, default on. */
export function useSingleKeyShortcutsEnabled(): [boolean, (v: boolean) => void] {
  const on = useSyncExternalStore(singleKey.subscribe, () => singleKeyOn)
  return [on, setSingleKey]
}

// ── the key handler (one document listener for the whole app) ───────────────

let chordPrefix: string | null = null
let chordTimer: ReturnType<typeof setTimeout> | undefined

function endChord(): void {
  chordPrefix = null
  clearTimeout(chordTimer)
}

/** Open composite widgets type ahead on letter keys without `preventDefault` (CR-M-3). */
const TYPEAHEAD_WIDGETS =
  '[role="listbox"], [role="menu"], [role="menubar"], [role="combobox"], [role="grid"], [role="tree"]'

/**
 * The layout-independent key (CR-M-2): on a Cyrillic layout physical K reports `л` and `/`
 * reports `.`, so letters outside printable ASCII and the unshifted Slash key read `e.code`.
 * Shift+Slash keeps `e.key` (`?` on a US layout).
 */
function keyOf(e: KeyboardEvent): string {
  if (e.code === 'Slash' && !e.shiftKey) return '/'
  if (/^[\x21-\x7e]$/.test(e.key)) return e.key.toLowerCase()
  // Stryker disable next-line Regex: dropping ^ or $ changes nothing observable, as no KeyboardEvent.code value has text before `Key` or after its letter (UI Events code spec).
  const letter = /^Key([A-Z])$/.exec(e.code)?.[1]
  return letter ? letter.toLowerCase() : e.key
}

/** ⌘ on Apple, Ctrl elsewhere; the other key is left alone (Ctrl+K is kill-line on macOS). */
function isModPressed(e: KeyboardEvent): boolean {
  return IS_APPLE ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.isComposing) return
  const key = keyOf(e)
  const list = shortcuts.get()

  if (e.metaKey || e.ctrlKey) {
    if (e.altKey || !isModPressed(e)) return
    const hit = list.find((s) => s.mod && s.key === key)
    if (hit) {
      e.preventDefault()
      endChord()
      hit.run()
    }
    return
  }
  const target = e.target instanceof Element ? e.target : null
  if (
    e.altKey ||
    !singleKeyOn ||
    isEditableTarget(target) ||
    target?.closest(TYPEAHEAD_WIDGETS) ||
    aDialogIsOpen()
  ) {
    endChord()
    return
  }

  const singles = list.filter((s) => !s.mod)
  if (chordPrefix !== null) {
    const hit = singles.find((s) => s.key === `${chordPrefix} ${key}`)
    endChord()
    // Inside the window the next key is read as the destination and nothing else fires.
    if (hit) {
      e.preventDefault()
      hit.run()
    }
    return
  }
  // A chord starts on the bare key only: Shift+G is not G (L-b).
  if (!e.shiftKey && singles.some((s) => s.key.startsWith(`${key} `))) {
    e.preventDefault()
    chordPrefix = key
    chordTimer = setTimeout(endChord, CHORD_WINDOW_MS)
    return
  }
  const hit = singles.find((s) => s.key === key)
  if (hit) {
    e.preventDefault()
    hit.run()
  }
}

function register(list: readonly Shortcut[]): () => void {
  if (shortcuts.get().length === 0) document.addEventListener('keydown', onKeyDown)
  shortcuts.set([...shortcuts.get(), ...list])
  return () => {
    const rest = shortcuts.get().filter((s) => !list.includes(s))
    shortcuts.set(rest)
    if (rest.length === 0) {
      document.removeEventListener('keydown', onKeyDown)
      endChord()
    }
  }
}

/**
 * Registers the shortcuts while mounted. The set is re-registered when a key, a label or the
 * count changes; `run` is read through a ref, so a new closure per render costs nothing.
 */
export function useShortcuts(list: readonly Shortcut[]): void {
  const latest = useRef(list)
  useLayoutEffect(() => {
    latest.current = list
  })
  const signature = list.map((s) => `${Boolean(s.mod)}:${s.key}:${s.id ?? s.label.id}`).join('|')
  useEffect(() => {
    // Stryker disable next-line OptionalChaining: the list length is in the signature, so index i always exists when a registered run fires; the chain only narrows the type.
    const stable = latest.current.map((s, i) => ({ ...s, run: () => latest.current[i]?.run() }))
    return register(stable)
  }, [signature])
}

/** Registers one shortcut while mounted. */
export function useShortcut(s: Shortcut): void {
  useShortcuts([s])
}

/** The registered shortcuts (for the sheet and the palette rows). */
export function useRegisteredShortcuts(): readonly Shortcut[] {
  return useSyncExternalStore(shortcuts.subscribe, shortcuts.get)
}

const SEARCH_LABEL = msg`Пошук на сторінці`

/** `/` focuses this screen's search input. */
export function useSearchShortcut(ref: RefObject<HTMLInputElement | null>): void {
  useShortcut({ key: '/', label: SEARCH_LABEL, group: 'general', run: () => ref.current?.focus() })
}

// ── page-aware palette actions ──────────────────────────────────────────────

/** Screens register their page actions; the palette lists them while the screen is mounted. */
export function usePageActions(actions: PaletteAction[]): void {
  const latest = useRef(actions)
  useLayoutEffect(() => {
    latest.current = actions
  })
  const signature = actions.map((a) => `${a.group}:${a.id}:${a.label.id}`).join('|')
  useEffect(() => {
    // Stryker disable next-line OptionalChaining: the action count is in the signature, so index i always exists when a registered run fires; the chain only narrows the type.
    const stable = latest.current.map((a, i) => ({ ...a, run: () => latest.current[i]?.run() }))
    pageActions.set([...pageActions.get(), ...stable])
    return () => pageActions.set(pageActions.get().filter((a) => !stable.includes(a)))
  }, [signature])
}

export function useRegisteredPageActions(): readonly PaletteAction[] {
  return useSyncExternalStore(pageActions.subscribe, pageActions.get)
}

// ── key-cap labels ──────────────────────────────────────────────────────────

/** ⌘ on Apple platforms, Ctrl elsewhere; read once (shell-v2 «Command palette»). */
export function isApplePlatform(
  nav: { platform: string; userAgentData?: { platform?: string } } | undefined,
): boolean {
  if (!nav) return false
  // Stryker disable next-line OptionalChaining: IS_APPLE below calls this at import, and the test DOM has no userAgentData, so the mutant throws while the module loads and the runner reports zero tests instead of a kill.
  return /mac|iphone|ipad/i.test(nav.userAgentData?.platform ?? nav.platform)
}

// `globalThis.navigator` is undefined, not a ReferenceError, outside a browser.
export const IS_APPLE: boolean = isApplePlatform(globalThis.navigator)

const KEY_CAPS: Record<string, string> = { Enter: '↵', Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓' }

/** The key caps a shortcut is drawn with, e.g. `['⌘', 'K']`, `['G', 'F']` (a chord). */
export function keyCaps(s: Pick<Shortcut, 'key' | 'mod'>): string[] {
  const keys = s.key.split(' ').map((k) => KEY_CAPS[k] ?? k.toUpperCase())
  return s.mod ? [IS_APPLE ? '⌘' : 'Ctrl', ...keys] : keys
}
