import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { CustomVariable } from '@crm/shared'
import { Fact } from '../../../documents/components/Facts'
import { PublishConfirm } from '../publish/PublishConfirm'
import { changedVariables } from './template-draft'
import type { TemplatePublish } from './use-template-publish'

// Module-level `msg` plural, not the `plural()` macro (breaks under Stryker, see TxDateField).
const VARIABLES = msg`{n, plural, one {# змінна} few {# змінні} many {# змінних} other {# змінної}}`

const describe = (variable: CustomVariable) =>
  variable.defaultValue ? `${variable.label}: ${variable.defaultValue}` : variable.label

export function TemplateConfirm({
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
  const variables = changedVariables(page.published.variables, page.content.variables)
  return (
    <PublishConfirm
      open={open}
      onClose={onClose}
      page={page}
      changesFirst
      title={<Trans>Опублікувати нову версію?</Trans>}
      text={
        <>
          <Trans>
            Поточна версія шаблону для ролі <strong>{roleLabel}</strong> буде деактивована
            (збережеться в історії). Нові співробітники побачать оновлений текст під час наступного
            онбордингу.
          </Trans>{' '}
          <Trans>Уже підготовлені контракти не зміняться.</Trans>
        </>
      }
      lead={<Fact label={t`Роль`}>{roleLabel}</Fact>}
      none={t`Не налаштовано`}
      doubt={
        <Trans>
          Невідомо, чи шаблон опубліковано: сервер цього не підтвердив. Перевірте, перш ніж
          надсилати ще раз.
        </Trans>
      }
      more={
        variables.length > 0
          ? {
              count: i18n._(VARIABLES.id, { n: variables.length }),
              list: (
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
              ),
            }
          : undefined
      }
    />
  )
}
