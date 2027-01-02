import { useLingui } from '@lingui/react/macro'
import { checkEdit, getEdit, useEdit } from '../edit-writes'
import { acknowledgeRowWrite, useRowWrite } from '../row-writes'
import { UnknownNotice } from './UnknownNotice'

/**
 * §9.2 unknown outcome on the detail / pane / panel: «Невідомо, чи збережено зміни» with «Оновити»
 * (refetch; a changed status ends the marker) and «Зрозуміло» (A-3, ends it now).
 */
export function RowWriteUnknownBanner({
  txId,
  onRefresh,
}: {
  txId: string
  /** Reads the row again; `false`: it could not be read. */
  onRefresh: () => Promise<boolean>
}) {
  const { t } = useLingui()
  const write = useRowWrite(txId)
  const edit = useEdit(txId)
  if (write?.phase !== 'unknown') return null
  // An edit is settled by a check of its own; after a reload only the fresh row can tell.
  const check = async () => {
    await checkEdit(txId)
    // Stryker disable next-line OptionalChaining: equivalent, an edit that is gone has taken this notice with it.
    return !getEdit(txId)?.isCheckFailed
  }
  return (
    <UnknownNotice
      key={txId}
      testId="row-write-unknown-banner"
      className="mb-4"
      advice={
        write.isEdit
          ? t`Оновіть, щоб перевірити, чи збережено зміни. Не вносьте їх ще раз, доки результат невідомий.`
          : write.attribution
            ? t`Оновіть, щоб перевірити, чи збережено зміну менеджера та його відсотка.`
            : t`Оновіть: статус покаже, чи зміну збережено. Не повторюйте дію, доки статус не оновиться.`
      }
      onCheck={write.isEdit && edit ? check : onRefresh}
      // Hiding the notice would not make the row safe to edit again.
      onAcknowledge={write.isEdit ? undefined : () => acknowledgeRowWrite(txId)}
    />
  )
}
