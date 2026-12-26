import { useEffect, useRef, type KeyboardEvent, type ReactNode, type SyntheticEvent } from 'react'
import { isEditableTarget } from '@/lib/shortcuts'

const stop = (e: SyntheticEvent) => {
  e.preventDefault()
  e.stopPropagation()
}

/**
 * The fields of a form. While its save runs (`held`) nothing in them changes, but they are not
 * `disabled`: that would drop the focus to the page body in the middle of a ⌘↵ (DS-M-4).
 */
export function HeldFieldset({
  held,
  disabled,
  className,
  children,
}: {
  held: boolean
  /** Nothing in it can be used yet, and nobody has been in it. */
  disabled?: boolean
  className?: string
  children: ReactNode
}) {
  const ref = useRef<HTMLFieldSetElement>(null)
  useEffect(() => {
    const fields = ref.current
    if (!held || !fields) return
    // Every way to change a text field: keys, paste, cut, drop, dictation. React has no such event.
    const refuse = (e: Event) => e.preventDefault()
    fields.addEventListener('beforeinput', refuse)
    return () => fields.removeEventListener('beforeinput', refuse)
  }, [held])
  const guards = held
    ? {
        onClickCapture: stop,
        // The browser drags a range by itself; unheard, the change is undone by React.
        onChangeCapture: (e: SyntheticEvent) => e.stopPropagation(),
        onPointerDownCapture: (e: SyntheticEvent) => e.stopPropagation(),
        onKeyDownCapture: (e: KeyboardEvent) => {
          // Moving around stays, and the keys of the whole form (⌘↵, Esc).
          const passes = e.key === 'Tab' || e.key === 'Escape' || e.metaKey || e.ctrlKey
          if (!passes && !isEditableTarget(e.target)) stop(e)
        },
      }
    : {}
  return (
    <fieldset
      ref={ref}
      data-testid="form-fields"
      disabled={disabled}
      aria-disabled={held || undefined}
      className={className}
      {...guards}
    >
      {children}
    </fieldset>
  )
}
