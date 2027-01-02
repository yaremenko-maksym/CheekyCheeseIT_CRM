import type { ReactNode } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { formatDate, type Document } from '@crm/shared'
import { getDocumentDisplayName } from '@/components/documents/document-display-name'
import { CATEGORY_LABEL_MESSAGES } from '@/components/documents/document-labels'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { OUTLINE_DESTRUCTIVE } from '@/components/ui/outline-destructive'
import { useLocale } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { Fact, Facts } from './Facts'

interface ConfirmProps {
  /** Open while set. */
  doc: Document | null
  /** Another action on this document has no answer yet. */
  busy: boolean
  onClose: () => void
  onConfirm: (doc: Document) => void
}

/**
 * A question before a delete: the facts, then two buttons. Radix puts the first focus on
 * «Скасувати», so Enter never deletes. Centred from 640 px, at the bottom edge on a phone.
 */
function Confirm({
  doc,
  busy,
  onClose,
  onConfirm,
  title,
  text,
  submit,
  children,
}: ConfirmProps & { title: ReactNode; text: ReactNode; submit: ReactNode; children: ReactNode }) {
  return (
    <AlertDialog open={doc !== null} onOpenChange={onClose}>
      <AlertDialogContent
        quietStart
        className="max-h-[var(--modal-height)] overflow-y-auto rounded-xl bg-card max-sm:bottom-[var(--modal-bottom)] max-sm:top-auto max-sm:translate-y-0 max-sm:rounded-b-none max-sm:p-4 sm:max-w-[440px]"
      >
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{text}</AlertDialogDescription>
        </AlertDialogHeader>
        <Facts>{children}</Facts>
        <AlertDialogFooter className="gap-2 sm:grid sm:grid-cols-2 sm:space-x-0">
          <AlertDialogCancel className="mt-0 h-11 lg:pointer-fine:h-9">
            <Trans>Скасувати</Trans>
          </AlertDialogCancel>
          <AlertDialogAction
            className={cn(OUTLINE_DESTRUCTIVE, 'h-11 lg:pointer-fine:h-9')}
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => onConfirm(doc!)}
          >
            {submit}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** A role other than ADMIN: the document goes to the archive, and only an ADMIN can bring it back. */
export function MoveToArchiveConfirm(props: ConfirmProps) {
  const { t, i18n } = useLingui()
  const { doc } = props
  return (
    <Confirm
      {...props}
      title={<Trans>Перенести в архів?</Trans>}
      text={<Trans>Документ піде в архів. Повернути його може адмін.</Trans>}
      submit={<Trans>Перенести в архів</Trans>}
    >
      <Fact label={t`Файл`}>{doc && getDocumentDisplayName(i18n, doc)}</Fact>
      <Fact label={t`Категорія`}>{doc && i18n._(CATEGORY_LABEL_MESSAGES[doc.category])}</Fact>
    </Confirm>
  )
}

/** ADMIN, in the archive: the file leaves the storage. */
export function HardDeleteConfirm({
  owner,
  ...props
}: ConfirmProps & { owner: string | undefined }) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const { doc } = props
  return (
    <Confirm
      {...props}
      title={<Trans>Видалити файл назавжди?</Trans>}
      text={<Trans>Файл зникне зі сховища. Відновити його не вийде.</Trans>}
      submit={<Trans>Видалити назавжди</Trans>}
    >
      <Fact label={t`Файл`}>{doc && getDocumentDisplayName(i18n, doc)}</Fact>
      <Fact label={t`Власник`}>{owner}</Fact>
      <Fact label={t`Видалено`}>
        {
          // Stryker disable next-line StringLiteral: without a known style the same full date is printed, and the types refuse it
          doc?.deletedAt ? formatDate(doc.deletedAt, locale, 'shortYYYY') : null
        }
      </Fact>
    </Confirm>
  )
}
