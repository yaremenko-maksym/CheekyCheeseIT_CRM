import type { ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'
import { AlertDialogCancel } from '@/components/ui/alert-dialog'
import { BusyButton } from '@/components/ui/busy-button'
import { Button } from '@/components/ui/button'
import { OUTLINE_DESTRUCTIVE } from '@/components/ui/outline-destructive'
import { useDeviceClass } from '@/hooks/use-device-class'

/** A sheet at the bottom of a phone, a 440 px box from 640 px. */
export const DIALOG_SURFACE =
  // Stryker disable next-line StringLiteral: presentational classes; no browser check measures them
  'rounded-xl bg-card max-sm:top-auto max-sm:bottom-[var(--modal-bottom)] max-sm:translate-y-0 max-sm:rounded-b-none max-sm:p-4 sm:max-w-[440px]'

/** Two equal halves; on a phone one under the other, the action first. */
export function DialogActions({
  busy,
  label,
  status,
  danger = false,
  question = false,
  disabled,
  testId,
  onRun,
  onCancel,
}: {
  busy: boolean
  label: string
  /** What the write does, for a screen reader while it runs. */
  status: ReactNode
  danger?: boolean
  /** In an AlertDialog: its own cancel, which takes the focus on open and closes it. */
  question?: boolean
  disabled?: boolean
  testId?: string
  onRun: () => void
  onCancel?: () => void
}) {
  const phone = useDeviceClass() === 'mobile'
  const act = (
    <BusyButton
      key="act"
      busy={busy}
      disabled={disabled}
      data-testid={testId}
      variant={
        danger
          ? // Stryker disable next-line StringLiteral: a presentational variant; the class below sets the outline
            'outline'
          : undefined
      }
      className={danger ? OUTLINE_DESTRUCTIVE : undefined}
      onClick={onRun}
    >
      {label}
    </BusyButton>
  )
  const Cancel = question ? AlertDialogCancel : Button
  const cancel = (
    <Cancel
      key="cancel"
      type="button"
      className="mt-0 h-11 border-0 bg-secondary text-secondary-foreground hover:bg-secondary/80 lg:pointer-fine:h-9"
      data-testid="cancel-button"
      disabled={busy}
      onClick={onCancel}
    >
      <Trans>Скасувати</Trans>
    </Cancel>
  )
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {phone ? [act, cancel] : [cancel, act]}
      <span role="status" className="sr-only">
        {busy ? status : null}
      </span>
    </div>
  )
}
