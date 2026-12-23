import { Trans, useLingui } from '@lingui/react/macro'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { FormAlert } from './FormAlert'
import {
  ContractNotReadyError,
  isUnknownOutcome,
  ManagerShareNotSavedError,
  type CreateFailure,
} from './useUserDialogMutations'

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
          Користувач з email {email} уже є в списку. Перевірте його, перш ніж створювати ще раз.
        </Trans>
      </FormAlert>
    )
  }
  if (failure === 'unknown') {
    return (
      <FormAlert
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
          Нічого не створено: користувач з email {email} уже є. Введене залишилось у формі.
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
            Нічого не створено. {email} або особистий email {personalEmail} уже використовує інший
            користувач. Введене залишилось у формі.
          </Trans>
        ) : (
          <Trans>
            Нічого не створено. {email} уже використовує інший користувач. Введене залишилось у
            формі.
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
      {getApiErrorMessage(error, t`Сервер відхилив запит.`)}{' '}
      <Trans>Нічого не створено, введене залишилось у формі.</Trans>
    </FormAlert>
  )
}

/** Both addresses of a request: a refusal of them is over once either is changed. */
export function addressesOf(value: { email: string; personalEmail: string }): string {
  return `${value.email} ${value.personalEmail}`
}

export function EditFailureAlert({ error }: { error: unknown }) {
  const { t } = useLingui()
  if (error instanceof ManagerShareNotSavedError) {
    return (
      <FormAlert
        testId="user-edit-share-failed"
        title={<Trans>Профіль збережено, але частку менеджера не збережено</Trans>}
      >
        {getApiErrorMessage(error.original, t`Спробуйте зберегти частку ще раз`)}
      </FormAlert>
    )
  }
  if (isUnknownOutcome(error)) {
    return (
      <FormAlert testId="user-edit-unknown" title={<Trans>Невідомо, чи зміни збережено</Trans>}>
        <Trans>Відповідь не надійшла. Введене залишилось у формі, збережіть ще раз.</Trans>
      </FormAlert>
    )
  }
  return (
    <FormAlert testId="user-edit-failed" title={<Trans>Не вдалося зберегти зміни</Trans>}>
      {getApiErrorMessage(error, t`Дані залишилися у формі, спробуйте ще раз.`)}
    </FormAlert>
  )
}

export function ContractFailure({ error }: { error: unknown }) {
  const { t } = useLingui()
  return error instanceof ContractNotReadyError ? (
    <FormAlert
      testId="user-contract-ready-failed"
      title={<Trans>Не вдалося позначити контракт готовим до підписання</Trans>}
    >
      {getApiErrorMessage(error.original, t`Текст збережено як чернетку. Спробуйте ще раз.`)}
    </FormAlert>
  ) : (
    <FormAlert
      testId="user-contract-save-failed"
      title={<Trans>Не вдалося зберегти контракт</Trans>}
    >
      {getApiErrorMessage(error, t`Текст залишився в редакторі. Спробуйте ще раз.`)}
    </FormAlert>
  )
}
