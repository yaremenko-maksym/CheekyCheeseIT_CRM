import { msg } from '@lingui/core/macro'
import type { ReactNode } from 'react'
import type { MessageDescriptor } from '@lingui/core'
import { Trans, useLingui } from '@lingui/react/macro'
import { cn } from '@/lib/utils'
import { EmailText } from '@/components/user-profile/RecordSection'
import { ConfirmCard } from './ConfirmCard'
import type { MoneyChange } from './money-changes'

// Stryker disable next-line StringLiteral: look only, happy-dom computes no layout
const PAIRS =
  'grid grid-cols-[max-content_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1 tabular-nums [&>dd]:text-right [&>dd]:[overflow-wrap:anywhere] [&>dt]:text-xs [&>dt]:text-muted-foreground'

// «Вийти» alone is «Log out» in the catalog.
// Stryker disable next-line ObjectLiteral,StringLiteral: Lingui's descriptor macro must read this object as a literal at compile time (the `{}` mutant makes the transform throw before any test runs)
const LEAVE = msg({ message: 'Вийти', context: 'leave a form without saving' })

/** What closing the form loses. */
export type LeaveReason =
  | 'create'
  | 'edit'
  | 'contract'
  | 'unknown'
  | 'unsaved'
  | 'writing'
  | 'archiving'
  | 'saving'
  | 'team'

export function LeaveConfirm({
  open,
  reason,
  email,
  onStay,
  onLeave,
}: {
  open: boolean
  reason: LeaveReason
  email: string
  onStay: () => void
  onLeave: () => void
}) {
  const { i18n } = useLingui()
  // Nothing is lost by the close, but the outcome is not known yet.
  const unknown =
    reason === 'unknown' ||
    reason === 'unsaved' ||
    reason === 'writing' ||
    reason === 'saving' ||
    reason === 'team'
  return (
    <ConfirmCard
      open={open}
      title={
        unknown ? (
          <Trans>Закрити форму?</Trans>
        ) : reason === 'archiving' ? (
          <Trans>Залишити сторінку?</Trans>
        ) : (
          <Trans>Вийти без збереження?</Trans>
        )
      }
      description={
        reason === 'unknown' ? (
          <Trans>
            Ще невідомо, чи створено <EmailText>{email}</EmailText>. Список оновиться, а над ним
            залишиться нагадування, доки це не з’ясується.
          </Trans>
        ) : reason === 'unsaved' ? (
          <Trans>
            Ще невідомо, чи зміни збережено. Над списком користувачів залишиться нагадування, доки
            це не з’ясується.
          </Trans>
        ) : reason === 'writing' ? (
          <Trans>Запит ще виконується, закриття його не скасує. Згодом перевірте список.</Trans>
        ) : reason === 'saving' ? (
          <Trans>Запит ще виконується, закриття його не скасує. Згодом перевірте профіль.</Trans>
        ) : reason === 'team' ? (
          <Trans>Запит ще виконується, закриття його не скасує. Згодом перевірте команду.</Trans>
        ) : reason === 'archiving' ? (
          <Trans>
            Запит ще виконується, вихід зі сторінки його не скасує. Згодом перевірте список.
          </Trans>
        ) : reason === 'create' ? (
          <Trans>Користувача не створено. Введені дані буде втрачено.</Trans>
        ) : reason === 'contract' ? (
          <Trans>
            Користувача вже створено. Незбережені зміни в тексті контракту буде втрачено.
          </Trans>
        ) : (
          <Trans>Незбережені зміни буде втрачено.</Trans>
        )
      }
      safe={<Trans>Залишитися</Trans>}
      act={unknown ? <Trans>Закрити</Trans> : i18n._(LEAVE)}
      // Stryker disable next-line BooleanLiteral,ConditionalExpression,LogicalOperator,EqualityOperator,StringLiteral: colour only, the label says what the button does
      destructive={!unknown && reason !== 'archiving'}
      onSafe={onStay}
      onAct={onLeave}
      testId="user-dialog-leave"
    />
  )
}

/** One value under the other, right-aligned (frame `confirm-salary`). */
function WasNow({
  was,
  now,
  diff,
}: {
  /** `null`: nothing was stored. */
  was: ReactNode
  now: ReactNode
  diff?: string | undefined
}) {
  return (
    <dl className={PAIRS}>
      <dt>
        <Trans>Було</Trans>
      </dt>
      <dd
        className={cn(
          // Stryker disable next-line StringLiteral: look only, happy-dom computes no layout
          'text-muted-foreground',
          was !== null && 'line-through',
        )}
      >
        {was ?? <Trans>Не вказано</Trans>}
      </dd>
      <dt>
        <Trans>Стане</Trans>
      </dt>
      <dd className="text-base font-semibold">{now}</dd>
      {diff ? (
        <>
          <dt>
            <Trans>Різниця</Trans>
          </dt>
          <dd className="text-muted-foreground">{diff}</dd>
        </>
      ) : null}
    </dl>
  )
}

/** The email is the Google login: a wrong one locks the person out, so a change asks first. */
export function EmailConfirm({
  open,
  name,
  was,
  now,
  tooSoon,
  onCancel,
  onConfirm,
}: {
  open: boolean
  name: string
  was: string
  now: string
  tooSoon?: () => boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <ConfirmCard
      open={open}
      title={<Trans>Змінити email?</Trans>}
      description={
        <Trans>
          Зміна email може розірвати вхід через Google для <strong>{name}</strong>. Переконайтеся,
          що користувач знає про зміну і за потреби змінить свій обліковий запис Google.
        </Trans>
      }
      safe={<Trans>Повернутися до форми</Trans>}
      act={<Trans>Підтвердити зміну</Trans>}
      onSafe={onCancel}
      tooSoon={tooSoon}
      onAct={onConfirm}
      testId="email-change-warning"
    >
      <div className="rounded-lg border border-border p-4 text-sm">
        <WasNow was={<EmailText>{was}</EmailText>} now={<EmailText>{now}</EmailText>} />
      </div>
    </ConfirmCard>
  )
}

/** Money is never written over in one press: «Було» and «Стане» for every changed value. */
export function MoneyConfirm({
  open,
  name,
  changes,
  onCancel,
  onConfirm,
}: {
  open: boolean
  name: string
  changes: MoneyChange[]
  onCancel: () => void
  onConfirm: () => void
}) {
  const { t, i18n } = useLingui()
  const text = (value: string | MessageDescriptor | null) =>
    value === null ? t`Не вказано` : typeof value === 'string' ? value : i18n._(value)
  return (
    <ConfirmCard
      open={open}
      wide
      title={<Trans>Зберегти зміну виплат?</Trans>}
      description={<Trans>{name}: перевірте нові значення перед збереженням.</Trans>}
      safe={<Trans>Повернутися до форми</Trans>}
      act={<Trans>Зберегти зміну</Trans>}
      onSafe={onCancel}
      onAct={onConfirm}
      testId="user-dialog-money-confirm"
    >
      <ul className="divide-y divide-border rounded-lg border border-border px-4 text-sm">
        {changes.map(({ field, label, was, now, diff, kept }) => (
          <li key={field} className="py-3" data-testid={`money-change-${field}`}>
            <p className="pb-1 font-medium">{i18n._(label)}</p>
            {kept ? (
              <dl className={PAIRS}>
                <dt>
                  <Trans>Не змінюється</Trans>
                </dt>
                <dd>{text(now)}</dd>
              </dl>
            ) : (
              <WasNow was={was === null ? null : text(was)} now={text(now)} diff={diff} />
            )}
          </li>
        ))}
      </ul>
    </ConfirmCard>
  )
}
