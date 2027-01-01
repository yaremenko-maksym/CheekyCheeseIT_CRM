export const interviewCardId = (id: string): string => `interview-card-${id}`

/**
 * A move takes the card out of its place together with the focus it held, or was about to get back
 * from the closing stage list. For a second, a focus nobody holds goes to the card in its new place,
 * or to `fallback` when the card is not on the screen (the phone shows one stage at a time).
 * It looks again on each tick: the optimistic write and the closing animation end later.
 * Returns a stop: the page that started it must not be outlived by it.
 */
export function focusMovedCard(id: string, fallback: () => HTMLElement | null): () => void {
  const until = Date.now() + 1000
  const timer = setInterval(() => {
    if (Date.now() >= until) clearInterval(timer)
    const held = document.activeElement
    if (held && held !== document.body && held.tagName !== 'MAIN') return
    const card = document.getElementById(interviewCardId(id))
    if (card) card.focus()
    else fallback()?.focus({ preventScroll: true })
  }, 50)
  return () => clearInterval(timer)
}
