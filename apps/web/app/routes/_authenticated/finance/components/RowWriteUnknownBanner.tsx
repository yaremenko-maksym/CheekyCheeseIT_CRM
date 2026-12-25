import { useLingui } from '@lingui/react/macro'
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { checkEdit, useEdit } from '../edit-writes'
import { acknowledgeRowWrite, useRowWrite } from '../row-writes'

/**
 * §9.2 unknown outcome on the detail / pane / panel: «Невідомо, чи зміну збережено» with «Оновити»
 * (refetch; a changed status ends the marker) and «Зрозуміло» (A-3, ends it now).
 */
export function RowWriteUnknownBanner({
  txId,
  onRefresh,
}: {
  txId: string
  onRefresh: () => void
}) {
  const { t } = useLingui()
  const write = useRowWrite(txId)
  const edit = useEdit(txId)
  if (write?.phase !== 'unknown') return null
  return (
    <div
      role="alert"
      data-testid="row-write-unknown-banner"
      className="mb-4 flex flex-col gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
    >
      <p className="flex items-start gap-2 font-medium">
        <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-300" />
        {write.isEdit ? t`Невідомо, чи збережено зміни` : t`Невідомо, чи зміну збережено`}
      </p>
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-11 sm:h-8 sm:pointer-coarse:h-11"
          // An edit is settled by a check of its own; after a reload only the fresh row can tell.
          onClick={edit ? () => void checkEdit(txId) : onRefresh}
          aria-disabled={edit?.isChecking}
        >
          {t`Оновити`}
        </Button>
        {/* Hiding the notice would not make the row safe to edit again. */}
        {!write.isEdit && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-11 sm:h-8 sm:pointer-coarse:h-11"
            onClick={() => acknowledgeRowWrite(txId)}
          >
            {t`Зрозуміло`}
          </Button>
        )}
      </div>
    </div>
  )
}
