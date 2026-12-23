import { Trans, useLingui } from '@lingui/react/macro'
import { useEffect } from 'react'
import type { UserProfileDto } from '@crm/shared'
import { checkWrite, mayStillRun, patchWrite, useWrites } from '@/lib/user-writes'
import { WriteDetail, WriteTitle } from '../UserWriteBanners'
import { FormAlert } from './FormAlert'
import { UserFormPanel, type PanelAction } from './UserFormPanel'

/**
 * In place of a fresh edit form while the last edit of the same person is not settled and its form
 * is gone (left with its page, or lost in a reload): two PATCHes at once would race (H-1).
 */
export function WaitingEdit({
  writeId,
  user,
  open,
  docked,
  onClose,
  onStart,
}: {
  writeId: string
  user: UserProfileDto
  open: boolean
  docked: boolean
  onClose: () => void
  /** The edit is settled: a fresh form with what the server has. */
  onStart: () => void
}) {
  const { t } = useLingui()
  const write = useWrites().find(({ id }) => id === writeId)
  const reopen = write?.onOpen
  useEffect(() => {
    if (!open || (write && !reopen)) return
    // Saved, and the snackbar has said so; or its own form still waits in another container.
    onClose()
    reopen?.()
  }, [open, write, reopen])

  const state = write?.state
  const checking = write?.checking
  const asks = write?.state === 'unknown' && write.onCheck !== undefined
  const primary: PanelAction =
    state === 'pending' || asks
      ? {
          label: checking ? <Trans>Перевіряємо…</Trans> : <Trans>Перевірити</Trans>,
          onClick: () => void checkWrite(writeId),
          testId: 'user-dialog-check',
          disabled: !asks || checking,
        }
      : {
          label: <Trans>Відкрити</Trans>,
          // After a reload nobody can compare the values any more; only the time is left to wait.
          onClick: () =>
            state === 'unknown' && mayStillRun(write)
              ? patchWrite(writeId, { stillRunning: true })
              : onStart(),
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
          <WriteDetail write={write} />
        </FormAlert>
      ) : null}
    </UserFormPanel>
  )
}
