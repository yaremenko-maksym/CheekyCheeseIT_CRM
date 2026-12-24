import { type ReactNode, useState } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { MarkdownDiff } from '@/components/admin/MarkdownDiff'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { diffText } from '@/lib/text-diff'
import { Fact, Facts } from '../../../documents/components/Facts'
import type { useVersionedPublish } from './use-versioned-publish'

// Module-level `msg` plurals, not the `plural()` macro (breaks under Stryker, see TxDateField).
const ADDED = msg`{n, plural, one {+# рядок} few {+# рядки} many {+# рядків} other {+# рядка}}`
const REMOVED = msg`{n, plural, one {−# рядок} few {−# рядки} many {−# рядків} other {−# рядка}}`

/** Lines added and removed, as the diff in the confirm draws them. */
function countLines(was: string, now: string): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const part of diffText(was, now)) {
    if (part.added) added += part.count
    if (part.removed) removed += part.count
  }
  return { added, removed }
}

type Page = Pick<
  ReturnType<typeof useVersionedPublish>,
  'current' | 'published' | 'content' | 'pending' | 'unknown' | 'checking' | 'failure'
> &
  Record<'publish' | 'check', () => Promise<boolean>> & { forgetFailure: () => void }

/** The one question before a publish, the same on a phone and on a desktop. */
export function PublishConfirm({
  open,
  onClose,
  page,
  title,
  text,
  lead,
  none,
  doubt,
  more,
}: {
  open: boolean
  onClose: () => void
  page: Page
  title: ReactNode
  text: ReactNode
  /** A row before «Було». */
  lead?: ReactNode
  /** What «Було» says before the first version. */
  none: string
  /** Said when it is not known whether the publish has happened. */
  doubt: ReactNode
  /** Changes outside the text. */
  more?: { count: string; list: ReactNode } | undefined
}) {
  const { t, i18n } = useLingui()
  const [showChanges, setShowChanges] = useState(false)
  const { current, published: was, content, pending, unknown, checking, failure } = page
  const lines = countLines(was.body, content.body)
  const changes = [
    lines.added > 0 && i18n._(ADDED.id, { n: lines.added }),
    lines.removed > 0 && i18n._(REMOVED.id, { n: lines.removed }),
    was.body !== content.body && !lines.added && !lines.removed && t`Кінці рядків`,
    more?.count,
  ].filter(Boolean)

  const close = () => {
    // The answer decides what the page shows next, so it is waited for here.
    if (pending) return
    page.forgetFailure()
    setShowChanges(false)
    onClose()
  }
  const run = async (action: () => Promise<boolean>) => {
    if (!(await action())) return
    setShowChanges(false)
    onClose()
  }

  return (
    <AlertDialog open={open} onOpenChange={close}>
      <AlertDialogContent
        data-testid="publish-confirm-dialog"
        className="flex max-h-[var(--modal-height)] flex-col rounded-xl bg-card max-sm:bottom-[var(--modal-bottom)] max-sm:top-auto max-sm:translate-y-0 max-sm:rounded-b-none max-sm:p-4 sm:max-w-[480px]"
      >
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="min-h-0 overflow-y-auto">
          <Facts>
            {lead}
            <Fact label={t`Було`}>{current ? t`Версія ${current.version}` : none}</Fact>
            <Fact label={t`Стане`}>{t`Версія ${(current?.version ?? 0) + 1}`}</Fact>
            <Fact label={t`Зміни`}>{changes.length > 0 ? changes.join(', ') : t`Без змін`}</Fact>
          </Facts>
          {showChanges ? (
            <div id="publish-changes" className="flex flex-col gap-3 pt-2">
              <MarkdownDiff oldText={was.body} newText={content.body} />
              {more?.list}
            </div>
          ) : null}
        </div>
        {unknown ? (
          <p role="alert" className="text-sm text-amber-400">
            {doubt}
          </p>
        ) : failure ? (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        ) : null}
        <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center">
          <Button
            type="button"
            variant="ghost"
            className="h-11 text-primary max-sm:order-2 sm:mr-auto lg:pointer-fine:h-9"
            aria-expanded={showChanges}
            aria-controls={showChanges ? 'publish-changes' : undefined}
            onClick={() => setShowChanges(!showChanges)}
          >
            {showChanges ? <Trans>Сховати зміни</Trans> : <Trans>Показати зміни</Trans>}
          </Button>
          <AlertDialogCancel
            className="mt-0 h-11 max-sm:order-3 lg:pointer-fine:h-9"
            disabled={pending}
            data-testid="cancel-button"
          >
            <Trans>Скасувати</Trans>
          </AlertDialogCancel>
          {unknown ? (
            <Button
              type="button"
              className="h-11 max-sm:order-1 lg:pointer-fine:h-9"
              aria-busy={checking || undefined}
              disabled={checking}
              onClick={() => void run(page.check)}
              data-testid="check-publish-button"
            >
              <Trans>Перевірити</Trans>
            </Button>
          ) : (
            <Button
              type="button"
              className="h-11 max-sm:order-1 lg:pointer-fine:h-9"
              aria-busy={pending || undefined}
              disabled={pending}
              onClick={() => void run(page.publish)}
              data-testid="confirm-publish-button"
            >
              <Trans>Опублікувати</Trans>
            </Button>
          )}
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}
