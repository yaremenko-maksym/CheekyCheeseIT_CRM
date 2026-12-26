/** Enter and Space press a control. */
const isPressKey = (key: string) => key === 'Enter' || key === ' '

/** The last of them that came down, until it is let go. */
let lastKey: string | undefined
let isClosed: boolean | undefined

/**
 * The other end of a press on a message of the corner: it closes the message and hands the focus back,
 * so the key that is still held must not press what has the focus now. Call it when the press closes
 * the message. The key is heard again once it is let go, here or, as nobody sees that, away from the
 * page; a new press counts at once.
 */
export function closedByPress(): void {
  isClosed = true
}

const forget = () => {
  lastKey = undefined
}

// Before every handler of the page.
document.addEventListener(
  'keydown',
  (event) => {
    if (!event.repeat) {
      if (!isPressKey(event.key)) return
      lastKey = event.key
      isClosed = false
    } else if (isClosed && event.key === lastKey) {
      event.preventDefault()
      event.stopPropagation()
    }
  },
  true,
)
document.addEventListener('keyup', (event) => event.key === lastKey && forget(), true)
window.addEventListener('blur', forget)
document.addEventListener('visibilitychange', forget)
