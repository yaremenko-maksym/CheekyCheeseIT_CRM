import { type ReactNode, useMemo, useRef, useState } from 'react'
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
import { useDeviceClass } from '@/hooks/use-device-class'
import { diffText } from '@/lib/text-diff'
import { cn } from '@/lib/utils'
import { Fact, Facts } from '../../../documents/components/Facts'
import { BusyButton } from '@/components/ui/busy-button'
import type { useVersionedPublish } from './use-versioned-publish'

// Module-level `msg` plurals, not the `plural()` macro (breaks under Stryker, see TxDateField).
const ADDED = msg`{n, plural, one {+# рядок} few {+# рядки} many {+# рядків} other {+# рядка}}`
const REMOVED = msg`{n, plural, one {−# рядок} few {−# рядки} many {−# рядків} other {−# рядка}}`

/**
 * How many lines the diff in the confirm draws as added and removed. A part of its own because
 * comparing is slow: it is drawn only while the question is open.
 */
function ChangesFact({ was, now, more }: { was: string; now: string; more: string | undefined }) {
  const { t, i18n } = useLingui()
  const parts = useMemo(
    () => diffText(was, now),
    // Stryker disable next-line ArrayDeclaration: neither text changes while the question is open
    [was, now],
  )
  if (!parts) {
    return <Fact label={t`Зміни`}>{[t`Текст змінено`, more].filter(Boolean).join(', ')}</Fact>
  }
  let added = 0
  let removed = 0
  for (const part of parts) {
    if (part.added) added += part.count
    if (part.removed) removed += part.count
  }
  const changes = [
    added > 0 && i18n._(ADDED.id, { n: added }),
    removed > 0 && i18n._(REMOVED.id, { n: removed }),
    was !== now && !added && !removed && t`Кінці рядків`,
    more,
  ].filter(Boolean)
  return <Fact label={t`Зміни`}>{changes.length > 0 ? changes.join(', ') : t`Без змін`}</Fact>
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
  changesFirst = false,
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
  /** On a phone «Показати зміни» stands above «Скасувати», not under it. */
  changesFirst?: boolean
}) {
  const { t } = useLingui()
  const phone = useDeviceClass() === 'mobile'
  const heading = useRef<HTMLHeadingElement>(null)
  const [showChanges, setShowChanges] = useState(false)
  const { current, published: was, content, pending, unknown, checking, failure } = page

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

  // Stryker disable next-line ConditionalExpression,LogicalOperator: picks a colour, which no unit test can see
  const quiet = phone && changesFirst
  const toggle = (
    <Button
      key="changes"
      type="button"
      variant={
        quiet
          ? // Stryker disable next-line StringLiteral: a colour, which no unit test can see
            'secondary'
          : // Stryker disable next-line StringLiteral: a colour, which no unit test can see
            'ghost'
      }
      className={cn(
        // Stryker disable next-line StringLiteral: happy-dom computes no layout, so no unit test can see a class
        'h-11 lg:pointer-fine:h-9',
        // Stryker disable next-line StringLiteral,ConditionalExpression,LogicalOperator,BooleanLiteral: a colour, which no unit test can see
        !quiet && 'text-primary',
      )}
      aria-expanded={showChanges}
      aria-controls={showChanges ? 'publish-changes' : undefined}
      onClick={() => setShowChanges(!showChanges)}
    >
      {showChanges ? <Trans>Сховати зміни</Trans> : <Trans>Показати зміни</Trans>}
    </Button>
  )
  const cancel = (
    <AlertDialogCancel
      key="cancel"
      className="mt-0 h-11 sm:ml-auto lg:pointer-fine:h-9"
      disabled={pending}
      data-testid="cancel-button"
    >
      <Trans>Скасувати</Trans>
    </AlertDialogCancel>
  )
  // One button in the page for both: the focus stays on it when the doubt begins.
  const act = (
    <BusyButton
      key="act"
      busy={unknown ? checking : pending}
      onClick={() => void run(unknown ? page.check : page.publish)}
      data-testid={unknown ? 'check-publish-button' : 'confirm-publish-button'}
    >
      {unknown ? <Trans>Перевірити</Trans> : <Trans>Опублікувати</Trans>}
    </BusyButton>
  )

  return (
    <AlertDialog open={open} onOpenChange={close}>
      <AlertDialogContent
        data-testid="publish-confirm-dialog"
        onOpenAutoFocus={(event) => {
          // Else it starts on «Скасувати», which on a phone may be under the end of the sheet.
          if (!phone) return
          event.preventDefault()
          heading.current!.focus()
        }}
        className="flex max-h-[var(--modal-height)] flex-col rounded-xl bg-card max-sm:bottom-[var(--modal-bottom)] max-sm:top-auto max-sm:translate-y-0 max-sm:rounded-b-none max-sm:p-4 sm:max-w-[480px]"
      >
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle ref={heading} tabIndex={-1} className="outline-none">
            {title}
          </AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="min-h-0 overflow-y-auto">
          <Facts>
            {lead}
            <Fact label={t`Було`}>{current ? t`Версія ${current.version}` : none}</Fact>
            <Fact label={t`Стане`}>{t`Версія ${(current?.version ?? 0) + 1}`}</Fact>
            <ChangesFact was={was.body} now={content.body} more={more?.count} />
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
          {!phone
            ? [toggle, cancel, act]
            : changesFirst
              ? [act, toggle, cancel]
              : [act, cancel, toggle]}
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}
