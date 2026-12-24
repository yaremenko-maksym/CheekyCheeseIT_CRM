import { useState } from 'react'

/**
 * The number of the current opening of a write form, used as the `key` of its body. `useOneAtATime`
 * holds its button for as long as the component lives, so each opening gets a body of its own:
 * another row can be sent while the request of the last one is still on its way.
 *
 * `shown` names what the form shows, null while it is closed. A close changes nothing, so the
 * closing animation keeps the body.
 */
export function useOpening(shown: string | boolean | null | undefined): number {
  const [last, setLast] = useState({ shown, number: 0 })
  if (last.shown !== shown) setLast({ shown, number: last.number + (shown ? 1 : 0) })
  return last.number
}
