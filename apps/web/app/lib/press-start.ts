/**
 * When and where the press that ends in a click began. A button can come to stand under a finger that
 * is down already; the browser still gives it the click. Only a start that was seen is known here: a
 * screen reader may send a click alone, or mouse events without a pointer.
 */
interface PressStart {
  at: number
  target: EventTarget | null
  /** When it was let go; none while it is down. */
  up: number | null
}

/** The mouse events and the click that a browser makes of a touch come this soon after it. */
export const AFTER_RELEASE_MS = 500

let last: PressStart | null = null

/** The start of the press that `event` belongs to, or null when none was seen. */
export function pressStart(event: { timeStamp: number }): PressStart | null {
  if (last === null || last.up === null) return last
  return event.timeStamp - last.up < AFTER_RELEASE_MS ? last : null
}

const begin = (event: Event) => {
  last = { at: event.timeStamp, target: event.target, up: null }
}
// A touch sends these too: then they are no new press.
const follow = (event: Event) => {
  if (pressStart(event) === null) begin(event)
}
// Only these two press anything: a screen reader sends its click while Control and Option are held.
const PRESS_KEYS = ['Enter', ' ']
// A held key repeats, but it came down once.
const beginKey = (event: KeyboardEvent) => {
  if (!event.repeat && PRESS_KEYS.includes(event.key)) begin(event)
}
const release = (event: Event) => {
  if (last) last = { ...last, up: event.timeStamp }
}
// On a Mac no `keyup` comes for a key that is let go while Cmd is held: Cmd ends that press.
const releaseKey = (event: KeyboardEvent) => {
  const endsOpenPress = event.key === 'Meta' && last?.up === null
  if (endsOpenPress || PRESS_KEYS.includes(event.key)) release(event)
}
// The end of a press goes to the window that has the focus by then.
const forget = () => {
  last = null
}

// Before every handler of the page, and also when one of them stops the event.
const early = { capture: true }
document.addEventListener('pointerdown', begin, early)
document.addEventListener('keydown', beginKey, early)
document.addEventListener('keyup', releaseKey, early)
for (const type of ['touchstart', 'mousedown']) document.addEventListener(type, follow, early)
for (const type of ['pointerup', 'pointercancel', 'touchend', 'touchcancel', 'mouseup'])
  document.addEventListener(type, release, early)
window.addEventListener('blur', forget)
document.addEventListener('visibilitychange', forget)
