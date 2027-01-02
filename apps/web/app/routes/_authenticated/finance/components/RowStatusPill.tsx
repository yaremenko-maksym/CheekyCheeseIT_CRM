import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { AlertTriangle, CircleX, Loader2 } from 'lucide-react'
import type { TransactionDto } from '@crm/shared'
import { cn } from '@/lib/utils'
import { STATUS_COLORS, statusLabelMessage } from '../constants'
import { draftIdOfRow } from '../draft-view'
import { useEdit, type EditWrite } from '../edit-writes'
import { useRowFailure } from '../row-failures'
import { isUnknownAction, useRowWrite, type RowWrite } from '../row-writes'
import { useEditStateText } from './EditPill'

/**
 * What stands in place of the status while a write on the row is not settled, the most urgent first;
 * none = the status. An action without an answer goes before an edit that waits.
 */
export function useWriteStateText(): (
  write: RowWrite | undefined,
  edit: EditWrite | undefined,
) => string[] {
  const { t } = useLingui()
  const editText = useEditStateText()
  return (write, edit) => {
    if (isUnknownAction(write)) return [t`Результат невідомий`, ...(edit ? [editText(edit)] : [])]
    if (write?.phase === 'pending' || edit?.phase === 'saving') return [t`Зберігається`]
    if (edit && edit.phase !== 'unknown') return [editText(edit)]
    if (write?.phase !== 'unknown') return []
    return [!edit || edit.isCheckFailed ? t`Перевірте транзакцію` : t`Результат невідомий`]
  }
}

/** The state of the row, and under it a write that was refused after its form was closed. */
export function RowStatusPill({ tx }: { tx: TransactionDto }) {
  const { t } = useLingui()
  const isRefused = useRowFailure(tx.id) !== undefined
  if (!isRefused) return <RowState tx={tx} />
  return (
    <span data-stack className="inline-flex flex-col items-end gap-1">
      <RowState tx={tx} />
      {/* The pill says it aloud. */}
      <span
        data-testid={`tx-row-write-failed-${tx.id}`}
        className="inline-flex items-center gap-1 rounded-full border border-destructive/60 px-2 text-xs leading-5 text-destructive"
      >
        <CircleX aria-hidden="true" className="size-3" />
        {t`Не збережено`}
      </span>
    </span>
  )
}

/** Something the person has to look at. §7 Live regions: announced once, when it appears. */
function Mark({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <span
      role="alert"
      data-testid={testId}
      className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 px-2 text-xs leading-5 text-amber-300"
    >
      <AlertTriangle aria-hidden="true" className="size-3" />
      {children}
    </span>
  )
}

/** «Видалено» on a deleted row, else the status on every non-`PAID` row; nothing on a paid one. */
function RowState({ tx }: { tx: TransactionDto }) {
  const { t, i18n } = useLingui()
  const write = useRowWrite(tx.id)
  const edit = useEdit(tx.id)
  const [text, editText] = useWriteStateText()(write, edit)
  // A create on its way: its row is shown before the server confirmed it.
  if (draftIdOfRow(tx.id))
    return <span className="text-xs leading-5 text-muted-foreground">{t`Зберігаємо`}</span>
  // §9.2 «Optimism: None»: the status slot carries the write's life, the row data stays as it was.
  const isUnknown = isUnknownAction(write)
  if (write?.phase === 'pending' || (edit?.phase === 'saving' && !isUnknown))
    return (
      <span
        role="status"
        data-testid={`tx-row-write-pending-${tx.id}`}
        className="inline-flex items-center gap-1 text-xs leading-5 text-muted-foreground"
      >
        <Loader2 aria-hidden="true" className="size-3 animate-spin motion-reduce:animate-none" />
        {text}
      </span>
    )
  if (isUnknown && edit)
    return (
      <span data-stack className="inline-flex flex-col items-end gap-1">
        <Mark testId={`tx-row-write-unknown-${tx.id}`}>{text}</Mark>
        <Mark testId={`tx-edit-${edit.phase}-${tx.id}`}>{editText}</Mark>
      </span>
    )
  if (edit && edit.phase !== 'unknown')
    return <Mark testId={`tx-edit-${edit.phase}-${tx.id}`}>{text}</Mark>
  if (write?.phase === 'unknown')
    return (
      <Mark testId={`tx-row-write-unknown-${tx.id}`}>
        {text}
        {edit?.isChecking && <span>{t`Перевіряємо`}</span>}
      </Mark>
    )
  if (tx.deletedAt)
    return (
      <span className="rounded-full border border-border px-2 text-xs leading-5 text-muted-foreground">
        {t`Видалено`}
      </span>
    )
  if (tx.status === 'PAID') return null
  return (
    <span
      // Stryker disable next-line StringLiteral: pill shape classes only; jsdom computes no layout, the per-width fidelity review checks them
      className={cn('rounded-full border px-2 text-xs leading-5', STATUS_COLORS[tx.status])}
      // The historical status-badge id the E2E specs read (TransactionRow kept it too).
      data-testid={`tx-status-badge-${tx.status.toLowerCase()}`}
    >
      {i18n._(statusLabelMessage(tx.status, tx.type))}
    </span>
  )
}
