import { Trans } from '@lingui/react/macro'
import { diffText } from '@/lib/text-diff'

const whole = (value: string, added: boolean) => ({ value, added, removed: !added })

interface MarkdownDiffProps {
  oldText: string
  newText: string
}

export function MarkdownDiff({ oldText, newText }: MarkdownDiffProps) {
  if (oldText === newText) {
    return (
      <div
        className="rounded-md border bg-muted/30 p-3 text-sm text-muted-foreground"
        data-testid="markdown-diff-empty"
      >
        <Trans>Змін немає. Вміст такий самий, як у поточній версії.</Trans>
      </div>
    )
  }

  if (oldText === '') {
    return (
      <div
        className="rounded-md border bg-muted/30 p-3 text-sm text-muted-foreground"
        data-testid="markdown-diff-initial"
      >
        <Trans>Перша публікація: весь вміст буде додано як новий.</Trans>
      </div>
    )
  }

  const parts = diffText(oldText, newText) ?? [whole(oldText, false), whole(newText, true)]

  if (!parts.some((part) => part.added || part.removed)) {
    return (
      <div
        className="rounded-md border bg-muted/30 p-3 text-sm text-muted-foreground"
        data-testid="markdown-diff-endings"
      >
        <Trans>Змінено лише кінці рядків, текст той самий.</Trans>
      </div>
    )
  }

  return (
    <div
      className="max-h-[300px] overflow-y-auto rounded-md border bg-muted/20 p-2 font-mono text-xs"
      data-testid="markdown-diff"
    >
      {parts.map((part, i) => {
        const cls = part.added
          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
          : part.removed
            ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 line-through'
            : 'text-muted-foreground'
        const prefix = part.added ? '+ ' : part.removed ? '- ' : '  '
        return (
          <pre key={i} className={`whitespace-pre-wrap px-2 py-0.5 ${cls}`}>
            {part.value
              .split('\n')
              .filter((line, idx, arr) => !(idx === arr.length - 1 && line === ''))
              .map((line) => `${prefix}${line}`)
              .join('\n')}
          </pre>
        )
      })}
    </div>
  )
}
