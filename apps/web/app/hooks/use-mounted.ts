import { useEffect, useRef, type RefObject } from 'react'

/** Whether the component is still on the screen, for an answer that may come after it has left. */
export function useMounted(): RefObject<boolean | null> {
  const mounted = useRef<boolean>(null)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  })
  return mounted
}
