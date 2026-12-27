import { Trans, useLingui } from '@lingui/react/macro'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { FormAlert } from './FormAlert'
import {
  ContractNotReadyError,
  isUnknownOutcome,
  ManagerShareNotSavedError,
  NotSentError,
  type CreateFailure,
} from './useUserDialogMutations'
import { EmailText } from '@/components/user-profile/RecordSection'
import { PayoutNotCheckedError } from './payout-check'

/** The archived person who has the refused email; restoring them is often the real way forward. */
export interface ArchivedHolder {
  name: string
  onOpen: () => void
}

function HolderLine({ name }: { name: string }) {
  return <Trans>Його має {name} (архів).</Trans>
}

const openProfile = ({ onOpen }: ArchivedHolder) => ({
  label: <Trans>Відкрити профіль</Trans>,
  onClick: onOpen,
  testId: 'user-email-holder-open',
})

/** Under a refused email of an edit, whose own message stands at the field. */
export function EmailHolderNotice({ holder }: { holder: ArchivedHolder }) {
  return (
    <FormAlert
      tone="notice"
      testId="user-edit-email-holder"
      title={<Trans>Цей email уже зайнятий</Trans>}
      actions={[openProfile(holder)]}
    >
      <HolderLine name={holder.name} />
    </FormAlert>
  )
}

export function CreateFailureAlert({
  failure,
  error,
  drop,
  email,
  personalEmail,
  holder,
  onOtherEmail,
  onWithoutPersonal,
}: {
  failure: CreateFailure
  error: unknown
  drop: boolean
  email: string
  personalEmail: string
  holder: ArchivedHolder | null
  onOtherEmail: () => void
  onWithoutPersonal: () => void
}) {
  const { t } = useLingui()
  if (failure === 'exists') {
    return (
      <FormAlert
        tone="notice"
        testId="user-create-exists"
        title={<Trans>Схоже, цього користувача вже створено</Trans>}
      >
        <Trans>
          Користувач з email <EmailText>{email}</EmailText> уже є в списку. Перевірте його, перш ніж
          створювати ще раз.
        </Trans>
      </FormAlert>
    )
  }
  if (failure === 'unknown') {
    return (
      <FormAlert
        tone="unknown"
        testId="user-create-unknown"
        title={
          drop ? (
            <Trans>Невідомо, чи дропа створено</Trans>
          ) : (
            <Trans>Невідомо, чи користувача створено</Trans>
          )
        }
      >
        <Trans>
          Відповідь не надійшла. Введене залишилось у формі. Другого користувача з цим email
          створити не можна: якщо його вже створено, «Спробувати ще раз» це покаже.
        </Trans>
      </FormAlert>
    )
  }
  if (failure === 'email-taken') {
    return (
      <FormAlert
        testId="user-create-email-taken"
        title={<Trans>Цей email уже зайнятий</Trans>}
        actions={holder ? [openProfile(holder)] : []}
      >
        <Trans>
          Нічого не створено: користувач з email <EmailText>{email}</EmailText> уже є. Введене
          залишилось у формі.
        </Trans>{' '}
        {holder ? <HolderLine name={holder.name} /> : null}
      </FormAlert>
    )
  }
  if (failure === 'address-taken') {
    return (
      <FormAlert
        testId="user-create-address-taken"
        title={<Trans>Адреса вже належить іншому користувачу</Trans>}
        actions={[
          {
            label: <Trans>Почати з іншим email</Trans>,
            onClick: onOtherEmail,
            testId: 'user-create-other-email',
          },
          ...(personalEmail
            ? [
                {
                  label: <Trans>Створити без особистого email</Trans>,
                  onClick: onWithoutPersonal,
                  testId: 'user-create-without-personal',
                },
              ]
            : []),
        ]}
      >
        {personalEmail ? (
          <Trans>
            Нічого не створено. <EmailText>{email}</EmailText> або особистий email{' '}
            <EmailText>{personalEmail}</EmailText> уже використовує інший користувач. Введене
            залишилось у формі.
          </Trans>
        ) : (
          <Trans>
            Нічого не створено. <EmailText>{email}</EmailText> уже використовує інший користувач.
            Введене залишилось у формі.
          </Trans>
        )}
      </FormAlert>
    )
  }
  return (
    <FormAlert
      testId="user-create-failed"
      title={
        drop ? (
          <Trans>Не вдалося створити дропа</Trans>
        ) : (
          <Trans>Не вдалося створити користувача</Trans>
        )
      }
    >
      {error instanceof NotSentError
        ? t`Перевірка не вдалася. Спробуйте ще раз.`
        : getApiErrorMessage(error, t`Сервер відхилив запит.`)}{' '}
      <Trans>Нічого не створено, введене залишилось у формі.</Trans>
    </FormAlert>
  )
}

/** Both addresses of a request: a refusal of them is over once either is changed. */
export function addressesOf(value: { email: string; personalEmail: string }): string {
  return `${value.email} ${value.personalEmail}`
}

interface CheckedProps {
  error: unknown
  /** A check found that nothing was saved. */
  checked: boolean
  /** The last check got no answer. */
  checkFailed: boolean | undefined
  /** The last check found nothing saved, but the server may not be done yet. */
  stillRunning: boolean | undefined
}

const NoAnswer = ({ checkFailed, stillRunning }: Omit<CheckedProps, 'error' | 'checked'>) =>
  checkFailed ? (
    <Trans>Перевірка не вдалася. Спробуйте ще раз.</Trans>
  ) : stillRunning ? (
    <Trans>Сервер ще може обробляти запит. Перевірте ще раз за хвилину.</Trans>
  ) : (
    <Trans>Відповідь не надійшла. Введене залишилось у формі.</Trans>
  )

/** Why nothing is sent now, beside «Зберегти» and beside «Відкрити» alike. */
export const HeldReason = () => (
  <Trans>Сервер ще може обробляти попередній запит. Спробуйте ще раз за хвилину.</Trans>
)

export function HeldNotice() {
  return (
    <FormAlert
      tone="notice"
      testId="user-edit-held"
      title={<Trans>Зміни ще не можна зберегти</Trans>}
    >
      <HeldReason />
    </FormAlert>
  )
}

/** Someone else changed the same fields since the form was opened; it was found before the send. */
export function MovedNotice({ testId, title }: { testId: string; title: React.ReactNode }) {
  return (
    <FormAlert tone="unknown" testId={testId} title={title}>
      <Trans>
        Нічого не надіслано. Поля показують поточні значення з сервера. Ваше значення стоїть під
        кожним зміненим полем. Перевірте й збережіть.
      </Trans>
    </FormAlert>
  )
}

/**
 * Someone else changed the same fields while this save had no answer; `payout`: the payout details,
 * found before the send.
 */
export function ConflictNotice({ payout }: { payout: boolean }) {
  return payout ? (
    <MovedNotice
      testId="payout-moved"
      title={<Trans>Реквізити змінили, поки форма була відкрита</Trans>}
    />
  ) : (
    <FormAlert
      tone="unknown"
      testId="user-edit-conflict"
      title={<Trans>Профіль змінили, поки зберігалися ваші зміни</Trans>}
    >
      <Trans>
        Поля показують поточні значення з сервера. Ваше значення стоїть під кожним зміненим полем.
        Перевірте й збережіть.
      </Trans>
    </FormAlert>
  )
}

/** The payout details could not be read right before the send, so nothing went out. */
export function PayoutNotCheckedAlert({ onRetry }: { onRetry: () => void }) {
  return (
    <FormAlert
      testId="payout-not-checked"
      title={<Trans>Не вдалося перевірити поточні реквізити</Trans>}
      actions={[
        { label: <Trans>Повторити</Trans>, onClick: onRetry, testId: 'payout-check-retry' },
      ]}
    >
      <Trans>Нічого не надіслано, зміни залишилися у формі.</Trans>
    </FormAlert>
  )
}

export function EditFailureAlert({
  error,
  checked,
  checkFailed,
  stillRunning,
  onRetry,
}: CheckedProps & { onRetry: () => void }) {
  const { t } = useLingui()
  if (error instanceof PayoutNotCheckedError) return <PayoutNotCheckedAlert onRetry={onRetry} />
  const shareOnly = error instanceof ManagerShareNotSavedError
  if (isUnknownOutcome(error) && !checked) {
    return (
      <FormAlert
        tone="unknown"
        testId="user-edit-unknown"
        title={
          shareOnly ? (
            <Trans>Профіль збережено, але невідомо, чи збережено частку менеджера</Trans>
          ) : (
            <Trans>Невідомо, чи зміни збережено</Trans>
          )
        }
      >
        <NoAnswer checkFailed={checkFailed} stillRunning={stillRunning} />
      </FormAlert>
    )
  }
  if (shareOnly) {
    const retry = t`Спробуйте зберегти частку ще раз`
    return (
      <FormAlert
        testId="user-edit-share-failed"
        title={<Trans>Профіль збережено, але частку менеджера не збережено</Trans>}
      >
        {checked ? retry : getApiErrorMessage(error.original, retry)}
      </FormAlert>
    )
  }
  return (
    <FormAlert testId="user-edit-failed" title={<Trans>Не вдалося зберегти зміни</Trans>}>
      {checked
        ? t`Дані залишилися у формі, спробуйте ще раз.`
        : getApiErrorMessage(error, t`Дані залишилися у формі, спробуйте ще раз.`)}
    </FormAlert>
  )
}

export function ContractFailure({
  error,
  checked,
  checkFailed,
  stillRunning,
  final,
}: CheckedProps & {
  /** The contract is no draft any more, so there is nothing to try again. */
  final: boolean
}) {
  const { t } = useLingui()
  const ready = error instanceof ContractNotReadyError
  const cause = ready ? error.original : error
  if (isUnknownOutcome(cause) && !checked) {
    return (
      <FormAlert
        tone="unknown"
        testId="user-contract-unknown"
        title={
          ready ? (
            <Trans>Невідомо, чи контракт позначено готовим до підписання</Trans>
          ) : (
            <Trans>Невідомо, чи контракт збережено</Trans>
          )
        }
      >
        <NoAnswer checkFailed={checkFailed} stillRunning={stillRunning} />
      </FormAlert>
    )
  }
  const said = (fallback: string) =>
    final
      ? t`Контракт уже готовий з іншим текстом. Ваш текст залишився в редакторі.`
      : checked
        ? fallback
        : getApiErrorMessage(cause, fallback)
  return ready ? (
    <FormAlert
      testId="user-contract-ready-failed"
      title={<Trans>Не вдалося позначити контракт готовим до підписання</Trans>}
    >
      {said(t`Текст збережено як чернетку. Спробуйте ще раз.`)}
    </FormAlert>
  ) : (
    <FormAlert
      testId="user-contract-save-failed"
      title={<Trans>Не вдалося зберегти контракт</Trans>}
    >
      {said(t`Текст залишився в редакторі. Спробуйте ще раз.`)}
    </FormAlert>
  )
}
