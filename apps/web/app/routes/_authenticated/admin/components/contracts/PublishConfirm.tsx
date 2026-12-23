import { useState } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { CustomVariable } from '@crm/shared'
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
import { Fact, Facts } from '../../../documents/components/Facts'
import { changedVariables, contentOf, countLines } from './template-draft'
import type { TemplatePublish } from './use-template-publish'

// Module-level `msg` plurals, not the `plural()` macro (breaks under Stryker, see TxDateField).
const ADDED = msg`{n, plural, one {+# рядок} few {+# рядки} many {+# рядків} other {+# рядка}}`
const REMOVED = msg`{n, plural, one {−# рядок} few {−# рядки} many {−# рядків} other {−# рядка}}`
const VARIABLES = msg`{n, plural, one {# змінна} few {# змінні} many {# змінних} other {# змінної}}`

const describe = (variable: CustomVariable) =>
  variable.defaultValue ? `${variable.label}: ${variable.defaultValue}` : variable.label

/** The one question before a publish, the same on a phone and on a desktop. */
export function PublishConfirm({
  open,
  onClose,
  roleLabel,
  page,
}: {
  open: boolean
  onClose: () => void
  roleLabel: string
  page: TemplatePublish
}) {
  const { t, i18n } = useLingui()
  const [showChanges, setShowChanges] = useState(false)
  const { template, content, pending, unknown, checking, failure } = page
  const was = contentOf(template)
  const lines = countLines(was.body, content.body)
  const variables = changedVariables(was.variables, content.variables)
  const changes = [
    lines.added > 0 && i18n._(ADDED.id, { n: lines.added }),
    lines.removed > 0 && i18n._(REMOVED.id, { n: lines.removed }),
    was.body !== content.body && !lines.added && !lines.removed && t`Кінці рядків`,
    variables.length > 0 && i18n._(VARIABLES.id, { n: variables.length }),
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
          <AlertDialogTitle>
            <Trans>Опублікувати нову версію?</Trans>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <Trans>
              Поточна версія шаблону для ролі <strong>{roleLabel}</strong> буде деактивована
              (збережеться в історії). Нові співробітники побачать оновлений текст під час
              наступного онбордингу.
            </Trans>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="min-h-0 overflow-y-auto">
          <Facts>
            <Fact label={t`Роль`}>{roleLabel}</Fact>
            <Fact label={t`Було`}>
              {template ? t`Версія ${template.version}` : t`Не налаштовано`}
            </Fact>
            <Fact label={t`Стане`}>{t`Версія ${(template?.version ?? 0) + 1}`}</Fact>
            <Fact label={t`Зміни`}>{changes.length > 0 ? changes.join(', ') : t`Без змін`}</Fact>
          </Facts>
          {showChanges ? (
            <div id="publish-changes" className="flex flex-col gap-3 pt-2">
              <MarkdownDiff oldText={was.body} newText={content.body} />
              {variables.length > 0 ? (
                <ul data-testid="publish-variable-changes" className="flex flex-col gap-2 text-sm">
                  {variables.map((change) => (
                    <li key={change.key} className="[overflow-wrap:anywhere]">
                      <code className="text-primary">{`{{${change.key}}}`}</code>
                      {change.was ? (
                        <del className="block text-rose-300">{describe(change.was)}</del>
                      ) : null}
                      {change.now ? (
                        <ins className="block text-emerald-300 no-underline">
                          {describe(change.now)}
                        </ins>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
        {unknown ? (
          <p role="alert" className="text-sm text-amber-400">
            <Trans>
              Невідомо, чи шаблон опубліковано: сервер цього не підтвердив. Перевірте, перш ніж
              надсилати ще раз.
            </Trans>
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
