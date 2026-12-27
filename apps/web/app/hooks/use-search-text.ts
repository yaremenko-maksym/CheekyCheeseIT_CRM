import { useEffect, useState } from 'react'

/** Longer than the address needs to follow the last letter. */
const SETTLED_MS = 2000

// Stryker disable next-line ArrayDeclaration: a text that nobody typed is never the address
const NOTHING: readonly string[] = []

/**
 * The text of a search field that lives in the address. The field shows what is typed at once and
 * the address follows: bound to the address, a fast typist loses letters and the caret. A value the
 * field did not write (back, a reset of the filters) still reaches it.
 */
export function useSearchText(address: string, write: (text: string) => void) {
  const [text, setText] = useState(address)
  const [seen, setSeen] = useState(address)
  /** Written, and not in the address yet, oldest first. */
  const [onTheWay, setOnTheWay] = useState(NOTHING)

  if (address !== seen) {
    setSeen(address)
    const own = onTheWay.indexOf(address)
    if (own === -1) setText(address)
    // The address may skip some, and never goes back to them.
    setOnTheWay(own === -1 || address === text ? NOTHING : onTheWay.slice(own + 1))
  }

  // What the address never took must not hide a later change from outside.
  useEffect(() => {
    const timer = setTimeout(() => setOnTheWay(NOTHING), SETTLED_MS)
    return () => clearTimeout(timer)
  }, [onTheWay])

  return {
    text,
    type: (next: string) => {
      setText(next)
      setOnTheWay((before) => [...before, next])
      write(next)
    },
  }
}
