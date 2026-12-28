import { useLayoutEffect, useRef, type ComponentPropsWithoutRef } from 'react'
import { Button } from '@/components/ui/button'

/** Best first. The `span` is the chip of the only HR, which has no button in it. */
const CONTROLS = [
  'button[aria-checked="true"]:not(:disabled)',
  'button:not(:disabled), span[tabindex="-1"]',
]

/**
 * The "try again" button of a list that did not load. When the list loads, the button goes away. If
 * it had the focus, the focus moves to the nearest control: the chosen option or the first control of
 * the field the button stood in, or of the dialog when that field has none. On a page the block with
 * `data-focus-home` stands for the dialog. Without either the focus is let go: the next control up
 * could be the navigation.
 */
export function RetryButton(props: ComponentPropsWithoutRef<typeof Button>) {
  const buttonRef = useRef<HTMLButtonElement>(null)

  useLayoutEffect(
    () => {
      const button = buttonRef.current!
      return () => {
        if (document.activeElement !== button) return
        // Stryker disable next-line ArrayDeclaration: the mutant's string has no `isConnected`, so the filter below drops it
        const homes: Element[] = []
        const edge = button.closest('[role="dialog"], [data-focus-home]')
        for (
          let home = button.parentElement;
          home && edge?.contains(home);
          home = home.parentElement
        )
          homes.push(home)
        // After this commit: only then is a select that waited for the list enabled.
        queueMicrotask(() => {
          homes
            .filter((home) => home.isConnected)
            .flatMap((home) => CONTROLS.map((control) => home.querySelector<HTMLElement>(control)))
            .find((control) => control !== null)
            ?.focus()
        })
      }
    },
    // Stryker disable next-line ArrayDeclaration: any constant dependency list runs the cleanup on unmount only
    [],
  )

  return <Button ref={buttonRef} type="button" variant="outline" {...props} />
}
