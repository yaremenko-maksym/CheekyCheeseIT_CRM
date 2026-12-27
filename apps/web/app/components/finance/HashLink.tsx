import { Trans } from '@lingui/react/macro'
import { ExternalLink } from 'lucide-react'
import { cn } from '@/lib/utils'

/** The link to a typed hash. Until there is one it only keeps its place, so no field moves under it. */
export function HashLink({ hash }: { hash: string | null | undefined }) {
  return (
    <a
      {...(hash
        ? { href: `https://etherscan.io/tx/${hash}`, target: '_blank', rel: 'noopener noreferrer' }
        : { 'aria-hidden': true })}
      className={cn(
        'inline-flex items-center gap-1 text-[11px] text-primary hover:underline pointer-coarse:min-h-11',
        !hash && 'invisible',
      )}
    >
      <Trans>Відкрити в Etherscan</Trans> <ExternalLink className="h-3 w-3" />
    </a>
  )
}
