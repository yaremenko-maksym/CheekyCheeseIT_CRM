import { useEffect, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import { Check, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'

const SAID_FOR_MS = 3000

/** A value to take away: the button stands in the field, and the line under it keeps its height. */
export function CopyField({
  value,
  label,
  failure,
}: {
  value: string
  label: string
  failure: string
}) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => setCopied(false), SAID_FOR_MS)
    return () => clearTimeout(timer)
  }, [copied])

  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
    } catch {
      toast.error(failure)
    }
  }

  return (
    <div>
      <div className="flex items-start rounded-lg border border-border bg-muted/20 pl-3">
        <code className="min-w-0 flex-1 py-3 font-mono text-[13px] leading-5 break-all">
          {value}
        </code>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-11 w-11 shrink-0 text-muted-foreground"
          aria-label={label}
          onClick={() => void copy()}
        >
          {copied ? (
            <Check aria-hidden className="h-4 w-4 text-green-400" />
          ) : (
            <Copy aria-hidden className="h-4 w-4" />
          )}
        </Button>
      </div>
      <p role="status" className="h-5 pt-0.5 text-[13px] leading-[18px] text-green-400">
        {copied ? <Trans>Скопійовано</Trans> : null}
      </p>
    </div>
  )
}
