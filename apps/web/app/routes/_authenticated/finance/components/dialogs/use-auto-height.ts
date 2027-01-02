import { useEffect, useRef, type RefObject } from 'react'

/** A description that grows with its text, up to the `max-h` of its class; then it scrolls inside. */
export function useAutoHeight(text: string): RefObject<HTMLTextAreaElement | null> {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = ref.current
    // Stryker disable next-line ConditionalExpression: the text field is mounted whenever the effect runs.
    if (!el) return
    // `auto` first: a shorter text must give its lines back.
    el.style.height = 'auto'
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight}px`
  }, [text])
  return ref
}
