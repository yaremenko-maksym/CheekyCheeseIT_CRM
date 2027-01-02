import { useEffect, useRef, useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Check, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { ICON_BUTTON } from '@/components/finance/write-dialog-styles'
import { Button } from '@/components/ui/button'

const COPIED_MS = 2000

/** «Копіювати хеш» beside a complete hash (§3.8). */
export function CopyHashButton({ hash }: { hash: string }) {
  const { t } = useLingui()
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  // Stryker disable next-line ArrayDeclaration: equivalent, a list with one constant never changes either.
  useEffect(() => () => clearTimeout(timer.current), [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(hash)
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), COPIED_MS)
    } catch {
      toast.error(t`Не вдалося скопіювати. Виділіть хеш вручну.`)
    }
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={ICON_BUTTON}
      onClick={() => void copy()}
      aria-label={copied ? t`Скопійовано` : t`Копіювати хеш`}
      data-testid="copy-hash"
    >
      {copied ? (
        <Check aria-hidden="true" className="h-3.5 w-3.5 text-emerald-500" />
      ) : (
        <Copy aria-hidden="true" className="h-3.5 w-3.5" />
      )}
    </Button>
  )
}
