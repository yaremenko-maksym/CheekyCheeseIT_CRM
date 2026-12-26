import { useEffect, useRef } from 'react'
import { FileText } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { ContractEditor } from '@/components/user-profile/contract/ContractEditor'
import { Skeleton } from '@/components/ui/skeleton'
import { FormAlert } from './FormAlert'

/**
 * The contract of a just created user, opened with «Додати контракт». The text and its two endings
 * live in the form; this is the screen.
 */
export function ContractStep({
  body,
  loadFailed,
  onRetry,
  onBodyChange,
  readOnly,
  final,
  unsaved,
}: {
  /** `null` while the draft loads. */
  body: string | null
  loadFailed: boolean
  onRetry: () => void
  onBodyChange: (body: string) => void
  readOnly: boolean
  /** No draft any more: the text is only read, and a banner says why. */
  final: boolean
  /** `body` was typed here and is not what the contract has. */
  unsaved: boolean
}) {
  const { t } = useLingui()
  const heading = useRef<HTMLHeadingElement>(null)
  // Stryker disable next-line OptionalChaining,ArrayDeclaration: equivalent, the heading is mounted when effects run, and a constant list runs them once
  useEffect(() => heading.current?.focus(), [])
  return (
    <div data-testid="wizard-contract-step">
      <div className="flex items-center gap-2 pb-4">
        <FileText aria-hidden className="h-5 w-5 text-muted-foreground" />
        <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">
          <Trans>Контракт</Trans>
        </h2>
      </div>
      {loadFailed ? (
        <FormAlert
          testId="user-contract-load-failed"
          title={<Trans>Не вдалося завантажити контракт</Trans>}
          actions={[
            {
              label: <Trans>Повторити</Trans>,
              onClick: onRetry,
              testId: 'user-contract-retry',
            },
          ]}
        />
      ) : (
        <>
          <p className="pb-1.5 text-sm text-muted-foreground">
            {final && unsaved ? (
              <Trans>Ваш незбережений текст</Trans>
            ) : (
              <Trans>Текст контракту</Trans>
            )}
          </p>
          {body === null ? (
            <Skeleton className="h-[480px] w-full" data-testid="user-contract-loading" />
          ) : (
            <ContractEditor
              value={body}
              onChange={onBodyChange}
              readOnly={readOnly}
              {...(final
                ? {
                    frozenBanner: t`Контракт уже не чернетка, тому змінити його текст не можна. Щоб внести правки, поверніть контракт у чернетку в профілі.`,
                  }
                : {})}
            />
          )}
          {final ? null : (
            <p className="pt-3 text-xs text-muted-foreground">
              <Trans>
                Коли контракт готовий до підписання, він піде на підпис. Чернетку можна доробити
                пізніше в профілі.
              </Trans>
            </p>
          )}
        </>
      )}
    </div>
  )
}
