import { Trans, useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import type { UserProfileDto } from '@crm/shared'
import { checkWrite, mayStillRun, patchWrite, useWrites } from '@/lib/user-writes'
import { WriteDetail, WriteTitle } from '../UserWriteBanners'
import { FormAlert } from './FormAlert'
import { HeldNotice, HeldReason } from './FormFailures'
import { UserFormPanel, type PanelAction } from './UserFormPanel'

/**
 * In place of a fresh edit form while the last edit of the same person may still be carried out and
 * its form is gone (left with its page, lost in a reload, or hidden with its banner): two PATCHes at
 * once would race (H-1).
 */
export function WaitingEdit({
  writeId,
  user,
  open,
  docked,
  onClose,
  onStart,
}: {
  /** Its entry; none once that was hidden, then only the time is waited for. */
  writeId: string | undefined
  user: UserProfileDto
  open: boolean
  docked: boolean
  onClose: () => void
  /** The edit is over: a fresh form with what the server has. */
  onStart: () => void
}) {
  const { t } = useLingui()
  const write = useWrites().find(({ id }) => id === writeId)
  const settled = writeId !== undefined && !write
  const reopen = write?.onOpen
  useEffect(() => {
    if (!open || !(settled || reopen)) return
    // Saved, and the snackbar has said so; or its own form still waits in another container.
    onClose()
    reopen?.()
  }, [open, settled, reopen])

  // Beside the list the banner of the same write would say it a second time (R4-M-3).
  const speaks = open && !settled && !reopen
  useEffect(() => {
    // Stryker disable next-line ConditionalExpression,LogicalOperator: equivalent, patching no write changes nothing; it narrows the type
    if (!speaks || writeId === undefined) return
    patchWrite(writeId, { open: true })
    return () => patchWrite(writeId, { open: false })
  }, [speaks, writeId])

  /** «Відкрити» was pressed before the time was over. */
  const [early, setEarly] = useState(false)
  const state = write?.state
  const checking = write?.checking
  const asks = write?.state === 'unknown' && write.onCheck !== undefined
  const primary: PanelAction =
    state === 'pending' || asks
      ? {
          label: checking ? <Trans>Перевіряємо…</Trans> : <Trans>Перевірити</Trans>,
          onClick: () => void checkWrite(String(writeId)),
          testId: 'user-dialog-check',
          disabled: !asks || checking,
        }
      : {
          label: <Trans>Відкрити</Trans>,
          onClick: () => (mayStillRun(user.id) ? setEarly(true) : onStart()),
          testId: 'user-dialog-open-fresh',
        }

  return (
    <UserFormPanel
      open={open}
      onRequestClose={onClose}
      docked={docked}
      dirty={false}
      title={t`Редагувати`}
      name={t`Редагувати користувача`}
      closeLabel={t`Закрити`}
      status={null}
      primary={primary}
    >
      {write ? (
        <FormAlert
          key={state}
          testId="user-edit-waiting"
          tone={state === 'pending' ? 'notice' : 'unknown'}
          title={<WriteTitle write={write} name={write.name || user.displayName} />}
        >
          {early ? <HeldReason /> : <WriteDetail write={write} />}
        </FormAlert>
      ) : settled ? null : (
        <HeldNotice />
      )}
    </UserFormPanel>
  )
}
