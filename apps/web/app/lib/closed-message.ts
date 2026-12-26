/** Enter and Space press a control. */
const isPressKey = (key: string) => key === 'Enter' || key === ' '

let last: { key: string; isClosed: boolean } | undefined

/**
 * The other end of a press on a message of the corner: it closes the message and hands the focus back,
 * so the key that is still held must not press what has the focus now. Call it when the press closes
 * the message. The key is heard again once it is let go, here or, as nobody sees that, away from the
 * page; a new press counts at once.
 */
export function closedByPress(): void {
  if (last) last = { ...last, isClosed: true }
}

const forget = () => {
  last = undefined
}

// Before every handler of the page.
document.addEventListener(
  'keydown',
  (event) => {
    if (!event.repeat) {
      if (isPressKey(event.key)) last = { key: event.key, isClosed: false }
    } else if (last?.isClosed && last.key === event.key) {
      event.preventDefault()
      event.stopPropagation()
    }
  },
  true,
)
document.addEventListener('keyup', (event) => event.key === last?.key && forget(), true)
window.addEventListener('blur', forget)
document.addEventListener('visibilitychange', forget)
