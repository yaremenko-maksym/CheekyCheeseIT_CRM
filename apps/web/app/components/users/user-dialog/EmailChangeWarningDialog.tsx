import { Trans } from '@lingui/react/macro'
import type { UserProfileDto } from '@crm/shared'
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

interface EmailChangeWarningDialogProps {
  pendingEmailChange: string | null
  editingUser: Pick<UserProfileDto, 'displayName'> | null
  originalEmail: string
  /** Every dismissal but Confirm (Cancel, Esc): the parent puts the original email back. */
  onCancel: () => void
  /** Confirm button: the parent keeps the new email and clears the pending change. */
  onConfirm: () => void
}

/**
 * ut-9: Email change warning. Confirms or reverts the email field.
 * Pure move out of UserDialog — behavior unchanged. The form stays in the
 * parent: revert logic lives in the `onCancel` handler it passes down.
 */
export function EmailChangeWarningDialog({
  pendingEmailChange,
  editingUser,
  originalEmail,
  onCancel,
  onConfirm,
}: EmailChangeWarningDialogProps) {
  return (
    <AlertDialog open={!!pendingEmailChange} onOpenChange={(o) => !o && onCancel()}>
      <AlertDialogContent data-testid="email-change-warning">
        <AlertDialogHeader>
          <AlertDialogTitle>
            <Trans>Змінити email?</Trans>
          </AlertDialogTitle>
          <AlertDialogDescription className="space-y-2">
            <span className="block">
              <Trans>
                Зміна email може розірвати вхід через Google для{' '}
                <strong>{editingUser?.displayName}</strong>. Переконайтеся, що користувач знає про
                зміну і за потреби змінить свій обліковий запис Google.
              </Trans>
            </span>
            <span className="block text-muted-foreground">
              <Trans>Старий:</Trans> <code className="px-1 rounded bg-muted">{originalEmail}</code>
              <br />
              <Trans>Новий:</Trans>{' '}
              <code className="px-1 rounded bg-muted">{pendingEmailChange}</code>
            </span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>
            <Trans>Скасувати</Trans>
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => {
              // the parent closes it: Radix's own close reports onOpenChange(false), a cancel here
              e.preventDefault()
              onConfirm()
            }}
            data-testid="email-change-confirm"
          >
            <Trans>Підтвердити зміну</Trans>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
