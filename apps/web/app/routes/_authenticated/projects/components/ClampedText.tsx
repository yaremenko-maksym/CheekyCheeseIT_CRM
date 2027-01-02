import { useLayoutEffect, useRef, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import { cn } from '@/lib/utils'

/** Long text shows three lines; the button appears only when something is really cut. */
export function ClampedText({ text, testId }: { text: string; testId?: string }) {
  const ref = useRef<HTMLParagraphElement>(null)
  const [cut, setCut] = useState<boolean>()
  const [open, setOpen] = useState(false)

  useLayoutEffect(() => {
    const node = ref.current!
    if (open) return
    const measure = () => setCut(node.scrollHeight > node.clientHeight)
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [text, open])

  return (
    <div className="pb-2">
      <p
        ref={ref}
        data-testid={testId}
        className={cn(
          // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
          'whitespace-pre-wrap py-1 text-[15px] leading-[22px] wrap-anywhere',
          !open && 'line-clamp-3',
        )}
      >
        {text}
      </p>
      {cut ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-ml-2 min-h-11 rounded-md px-2 text-[15px] font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:pointer-fine:min-h-8"
        >
          {open ? <Trans>Згорнути</Trans> : <Trans>Читати повністю</Trans>}
        </button>
      ) : null}
    </div>
  )
}
